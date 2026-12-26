import { startIo } from "../io/context.ts";
import { spawn } from "node:child_process";
import { WorkbenchError } from "./storage.ts";
export async function command(
  executable: string,
  args: string[],
  options: {
    cwd: string;
    timeout?: number;
    env?: NodeJS.ProcessEnv;
    maxBytes?: number;
    truncate?: boolean;
    signal?: AbortSignal;
    /** Bounded UTF-8 stdin for NUL-delimited read commands. */
    input?: string;
    /** Byte-preserving output for length-framed Git data. */
    encoding?: 'utf8' | 'latin1';
    ioQueueMs?: number;
    ioAcceptExit?: boolean;
  },
) {
  if (options.signal?.aborted) throw new WorkbenchError("observer_cancelled", `${executable} cancelled before spawn`);
  if (options.input !== undefined && Buffer.byteLength(options.input) > 64 * 1024) throw new WorkbenchError('input_limit', 'Command input exceeded limit');
  const gitCommand=args.find(a => !a.startsWith('-') && !a.includes('/') && a!=='core.fsmonitor=false');
  const knownGit=new Set(['status','rev-parse','rev-list','for-each-ref','show-ref','diff','diff-tree','log','show','cat-file','ls-files','ls-tree','check-ignore','symbolic-ref','merge-base','worktree','branch','fetch','config','add','commit','reset','restore','checkout','switch','merge','update-ref','clean','init','remote']);
  const signature=executable==='git'?'git '+(knownGit.has(gitCommand||'')?gitCommand:'command'):executable.split(/[\\/]/).at(-1)||'process';
  const endIo = startIo(executable === "git" ? "git" : "process", signature, { repository: options.cwd, queueMs: options.ioQueueMs });
  return new Promise<{ stdout: string; stderr: string; code: number; truncated: boolean; bytes: number }>(
    (resolve, reject) => {
      const child = spawn(executable, args, {
        cwd: options.cwd,
        env: options.env || process.env,
        stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
      const kill = () => {
        // A failed spawn can still have a native handle but no PID. Never call
        // ChildProcess.kill in that state: pid 0 may target the caller group.
        if (!child.pid || child.pid <= 0) return;
        try {
          if (process.platform !== "win32" && child.pid)
            process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        } catch {}
      };
      const stdout: Buffer[] = [],
        stderr: Buffer[] = [];
      let truncated = false;
      let bytes = 0,
        failure: WorkbenchError | null = null;
      let settled = false;
      const timer = setTimeout(() => {
        failure = new WorkbenchError(
          "process_timeout",
          `${executable} timed out`,
        );
        kill();
      }, options.timeout || 10000);
      const collect = (chunks: Buffer[], chunk: Buffer) => {
        const previous = bytes;
        bytes += chunk.length;
        const maxBytes = options.maxBytes || 32 * 1024 * 1024;
        if (bytes > maxBytes && options.truncate && chunks === stdout) {
          if (!truncated) { chunks.push(chunk.subarray(0, Math.max(0, maxBytes - previous))); truncated = true; kill(); }
        } else if (bytes > maxBytes) {
          failure = new WorkbenchError(
            "output_limit",
            `${executable} output exceeded limit`,
          );
          kill();
        } else chunks.push(chunk);
      };
      const onAbort = () => {
        if (settled || failure) return;
        failure = new WorkbenchError("observer_cancelled", `${executable} cancelled`);
        kill();
      };
      if (options.signal?.aborted) onAbort();
      else options.signal?.addEventListener("abort", onAbort, { once: true });
      child.stdout!.on("data", (chunk: Buffer) => collect(stdout, chunk));
      child.stderr!.on("data", (chunk: Buffer) => collect(stderr, chunk));
      child.once("error", (error) => {
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        endIo({ code: "process_unavailable" });
        reject(new WorkbenchError("process_unavailable", error.message));
      });
      // Resolve only on close: no caller starts a replacement while a timed-out
      // mutation is still writing files.
      child.once("close", (code) => {
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        endIo(failure || (code && !options.ioAcceptExit ? { code: "exit_" + code } : undefined), bytes);
        if (failure) reject(failure);
        else
          resolve({
            stdout: options.encoding === 'latin1'
              ? Buffer.concat(stdout).toString('latin1')
              : decodeOutput(Buffer.concat(stdout), truncated),
            stderr: Buffer.concat(stderr).toString("utf8"),
            code: truncated ? 0 : code ?? -1,
              truncated, bytes,
          });
      });
      child.stdin?.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'EPIPE' || settled) return;
        failure = new WorkbenchError('process_input_failed', error.message); kill();
      });
      if (options.input !== undefined) child.stdin?.end(options.input, 'utf8');
    },
  );
}

function decodeOutput(data: Buffer, truncated: boolean): string {
  if (!truncated) return data.toString('utf8');
  let start = data.length - 1;
  while (start >= 0 && (data[start] & 0xc0) === 0x80) start--;
  if (start >= 0) {
    const lead = data[start], width = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
    if (start + width > data.length) data = data.subarray(0, start);
  }
  return data.toString('utf8');
}
