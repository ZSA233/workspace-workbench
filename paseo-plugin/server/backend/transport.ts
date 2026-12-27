import { withIo } from "../io/context.ts";
import { remainingMs } from "../../shared/request-deadline.mjs";
import { acquireProjectLease } from "./lease.ts";
import { createServer, createConnection, type Socket } from "node:net";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  unlinkSync,
} from '../io/fs.ts';
import { dirname } from "node:path";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { createInterface } from "node:readline";
import { Service } from "./service.ts";
import {
  atomicJson,
  canonical,
  issue,
  optionalJson,
  WorkbenchError,
  type Json,
} from "./storage.ts";
const cancellableMethods = new Set([
  'html.locate',
  'organizer.materials',
  'workspace.tests',
  'cache.list', 'cache.task',
  "workspace.environment", "observer.versions", "organizer.versions", "workspace.list", "workspace.detail", "workspace.identify",
  "workspace.orphan.preview", "repository.summary", "repository.compare", "repository.graph", "repository.changes", "repository.diff",
]);
export async function socketAlive(path: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", (e: NodeJS.ErrnoException) => {
      socket.destroy();
      if (["ENOENT", "ECONNREFUSED"].includes(e.code || "")) resolve(false);
      else reject(e);
    });
    socket.setTimeout(2000, () => {
      socket.destroy();
      reject(
        new WorkbenchError(
          "observer_owner_slow",
          "existing socket did not answer within the stale-check budget; retained",
        ),
      );
    });
  });
}
export async function response(service: Service, raw: string, signal?: AbortSignal): Promise<Json> {
  let id: unknown = null;
  try {
    const request = JSON.parse(raw);
    if (!request || typeof request !== "object" || Array.isArray(request))
      throw new WorkbenchError("request_invalid", "request must be an object");
    id = request.id ?? null;
    if (
      request.params != null &&
      (typeof request.params !== "object" || Array.isArray(request.params))
    )
      throw new WorkbenchError("request_invalid", "params must be an object");
    if (['repository.diff.read', 'observer.refresh'].includes(request.method) && Number.isFinite(request.deadline)) {
      if (!remainingMs(request.deadline)) throw new WorkbenchError('observer_timeout', 'Diff control request expired before dispatch');
      request.params = { ...(request.params || {}), readDeadline: request.deadline };
    }
    if (cancellableMethods.has(String(request.method)) && Number.isFinite(request.deadline)) {
      const remaining = remainingMs(request.deadline);
      if (!remaining) throw new WorkbenchError('observation_timeout', 'request deadline expired before backend dispatch');
      request.params = { ...(request.params || {}), observationBudgetMs: Math.min(remaining, Number(request.params?.observationBudgetMs) || remaining) };
    }
    return {
      id,
      ok: true,
      result: await withIo(service.io, request.io || {source:request.method,trigger:"unknown"},()=>service.handle(
        String(request.method || ""),
        request.params || {},
        signal,
      )),
    };
  } catch (error) {
    return { id, ok: false, error: issue(error) };
  }
}
export async function serveSocket(
  service: Service,
  token: string,
  instanceId = randomUUID(),
) {
  const path = service.config.socketPath,
    ownerPath = `${path}.owner.json`;
  if (Buffer.byteLength(path) > (process.platform === "darwin" ? 103 : 107))
    throw new WorkbenchError(
      "socket_path_invalid",
      "Unix socket path is too long; configure socketPath:auto with a shorter home or an explicit short path",
    );
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (existsSync(path)) {
    const before = lstatSync(path);
    if (!before.isSocket())
      throw new WorkbenchError(
        "socket_path_invalid",
        "socket path is not a Unix socket",
      );
    if (await socketAlive(path))
      throw new WorkbenchError(
        "observer_busy",
        "another backend owns this socket",
      );
    const after = lstatSync(path);
    if (before.ino !== after.ino || before.dev !== after.dev)
      throw new WorkbenchError(
        "observer_busy",
        "socket owner changed during stale check",
      );
    unlinkSync(path);
  }
  const releaseLease = acquireProjectLease(service.config.recordsRoot);
  const sockets = new Set<Socket>(),
    tasks = new Set<Promise<unknown>>(),
    pendingTasks = new Map<Promise<unknown>, { socket: Socket; controller: AbortController; cancellable: boolean; method: string; startedAt: number; aborted: boolean }>();
  let cancelledRequests = 0;
  let completedRequests = 0;
  let bound: { ino: number; dev: number } | null = null;
  let closing = false,
    closed: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closed) return closed;
    closing = true;
    closed = (async () => {
      // A shutdown must not wait for read-only work that can no longer return
      // to a client.  Abort first so Git children and their queue slots are
      // released before the service drains.
      for (const entry of pendingTasks.values()) {
        if (entry.cancellable && !entry.aborted) {
          entry.aborted = true;
          cancelledRequests++;
          entry.controller.abort();
        }
      }
      await Promise.allSettled([...tasks]);
      try {
        await service.close();
      } finally {
        server.close();
        for (const socket of sockets) socket.destroy();
        releaseLease();
        try {
          const current = existsSync(path) ? lstatSync(path) : null;
          if (bound && current?.ino === bound.ino && current.dev === bound.dev)
            unlinkSync(path);
          if (optionalJson(ownerPath).instanceId === instanceId)
            unlinkSync(ownerPath);
        } catch {}
      }
    })();
    return closed;
  };
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => {
      sockets.delete(socket);
      for (const entry of pendingTasks.values())
        if (entry.socket === socket && entry.cancellable && !entry.aborted) {
          entry.aborted = true;
          cancelledRequests++;
          entry.controller.abort();
        }
    });
    let buffer = "",
      pending = 0;
    socket.setEncoding("utf8");
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > 1024 * 1024) {
        socket.destroy();
        return;
      }
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;
        if (++pending > 32) {
          socket.destroy();
          return;
        }
        let request: Json = {};
        try {
          const parsed = JSON.parse(line);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
            request = parsed;
        } catch {}
        if (request?.method === "observer.health") {
          socket.write(
            JSON.stringify({
              id: request.id,
              ok: true,
              result: {
                ...service.health(),
                instanceId,
                process: {
                  pid: process.pid,
                  configPath: canonical(service.config.configPath),
                  instanceId,
                  closing,
                  activeRequests: tasks.size,
                  activeReadRequests: [...pendingTasks.values()].filter(entry => entry.cancellable).length,
                  oldestRequestMs: pendingTasks.size ? Math.max(...[...pendingTasks.values()].map(entry => Date.now() - entry.startedAt)) : 0,
                  cancelledRequests,
                  completedRequests,
                },
              },
            }) + "\n",
          );
          pending--;
          continue;
        }
        if (request?.method === "observer.shutdown") {
          const supplied = Buffer.from(String(request.params?.token || "")),
            expected = Buffer.from(token);
          if (
            !token ||
            supplied.length !== expected.length ||
            !timingSafeEqual(supplied, expected)
          ) {
            socket.write(
              JSON.stringify({
                id: request.id,
                ok: false,
                error: {
                  code: "process_identity_unverified",
                  message: "shutdown token mismatch",
                },
              }) + "\n",
            );
            pending--;
            continue;
          }
          socket.write(
            JSON.stringify({
              id: request.id,
              ok: true,
              result: { stopping: true },
            }) + "\n",
          );
          pending--;
          void close();
          continue;
        }
        if (tasks.size >= 64) {
          socket.write(
            JSON.stringify({
              id: request.id,
              ok: false,
              error: {
                code: "observer_busy",
                message: "backend request limit reached; retry",
              },
            }) + "\n",
          );
          pending--;
          continue;
        }
        if (closing) {
          socket.write(
            JSON.stringify({
              id: request.id,
              ok: false,
              error: {
                code: "observer_closing",
                message: "backend is shutting down; retry",
              },
            }) + "\n",
          );
          pending--;
          continue;
        }
        let parsedMethod = "";
        try { parsedMethod = String((JSON.parse(line) as { method?: unknown }).method || ""); } catch {}
        const controller = new AbortController();
        const deadlineTimer = cancellableMethods.has(parsedMethod) && Number.isFinite(request.deadline)
          ? setTimeout(() => controller.abort(), remainingMs(request.deadline)) : undefined;
        let task: Promise<unknown>;
        task = response(service, line, controller.signal)
          .then((value) => {
            const serializeStarted=Date.now();
            const wire=JSON.stringify(value) + "\n";
            if(parsedMethod === 'observer.refresh') service.observation.refresh.recordTransfer(String(request.params?.requestId || ''),Date.now()-serializeStarted,Buffer.byteLength(wire),!socket.destroyed);
            if (!socket.destroyed) socket.write(wire);
          })
          .finally(() => {
            clearTimeout(deadlineTimer);
            pending--;
            tasks.delete(task);
            pendingTasks.delete(task);
            completedRequests++;
          });
        tasks.add(task);
        pendingTasks.set(task, { socket, controller, cancellable: cancellableMethods.has(parsedMethod), method: parsedMethod, startedAt: Date.now(), aborted: false });
      }
    });
  });
  const previousUmask = process.umask(0o077);
  try {
    await new Promise<void>((resolve, reject) => {
      const failed = (error: Error) => {
        releaseLease();
        reject(error);
      };
      server.once("error", failed);
      server.listen(path, () => {
        server.off("error", failed);
        resolve();
      });
    });
  } finally {
    process.umask(previousUmask);
  }
  bound = lstatSync(path);
  try {
    chmodSync(path, 0o600);
    atomicJson(ownerPath, {
      version: 1,
      implementation: "node",
      configPath: canonical(service.config.configPath),
      socketPath: path,
      pid: process.pid,
      parentPid: process.ppid,
      instanceId,
      token,
    });
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
  server.on("error", () => {
    void close();
  });
  return { close, instanceId };
}
export async function serveStdio(service: Service) {
  const releaseLease = acquireProjectLease(service.config.recordsRoot);
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  try {
    for await (const line of lines)
      if (line.trim())
        process.stdout.write(
          JSON.stringify(await response(service, line)) + "\n",
        );
  } finally {
    try {
      await service.close();
    } finally {
      releaseLease();
    }
  }
}
