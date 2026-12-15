import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { PluginServerContext } from '@getpaseo/plugin/server';
import { usageRpc, type UsageResult } from '../../shared/usage.ts';
import { resolveProject } from '../projects.ts';
export function registerUsage(server: PluginServerContext, resolveRoot: () => string | null) {
  const home = process.env.PASEO_HOME?.replace(/^~(?=\/|$)/, homedir()) || join(homedir(), '.paseo');
  const pending = new Map<number, { resolve: (r: UsageResult) => void; reject: (e: Error) => void }>();
  let serial = 0,
    worker: Worker | undefined,
    closed = false,
    retry: NodeJS.Timeout | undefined;
  function start() {
    if (closed) return;
    // Managed updates publish the new checkout only after contribution returns.
    // Never keep a path captured during activation across worker restarts.
    const root = resolveRoot();
    if (!root) {
      retry = setTimeout(start, 500);
      return;
    }
    const w = (worker = new Worker(join(root, 'server/usage/worker.ts'), {
      execArgv: ['--experimental-strip-types'],
      workerData: {
        path: join(home, 'workbench', 'usage.sqlite'),
        isolated: process.env.WORKBENCH_TEST_HOST_DROP === '1',
      },
    }));
    w.on('message', ({ id, error, result }) => {
      const p = pending.get(id);
      pending.delete(id);
      if (error) p?.reject(Error(error));
      else p?.resolve(result);
    });
    w.on('error', (error) => console.warn('workbench_usage_worker_unavailable', (error as NodeJS.ErrnoException).code || 'startup'));
    w.on('exit', () => {
      worker = undefined;
      for (const p of pending.values()) p.reject(Error('usage_unavailable'));
      pending.clear();
      if (!closed) retry = setTimeout(start, 30000);
    });
  }
  start();
  server.handle(usageRpc, (input) => {
    const projectConfig = resolveProject(input).configPath;
    const id = ++serial;
    return new Promise<UsageResult>((resolve, reject) => {
      if (!worker || pending.size >= 64) return reject(Error('usage_unavailable'));
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(Error('usage_timeout'));
      }, 10000);
      pending.set(id, {
        resolve: (r) => {
          clearTimeout(timeout);
          resolve(r);
        },
        reject: (e) => {
          clearTimeout(timeout);
          reject(e);
        },
      });
      worker.postMessage({ id, query: { ...input, projectConfig } });
    });
  });
  const cleanups = (['agent.turn_started', 'agent.turn_ended', 'agent.archived'] as const).map((name) =>
    server.on(name, (event) => {
      worker?.postMessage({ agent: event.agent.id, phase: name === 'agent.turn_started' ? 'start' : 'end' });
    }),
  );
  return async () => {
    closed = true;
    clearTimeout(retry);
    for (const f of cleanups) f();
    if (worker) {
      const w = worker;
      w.postMessage({ phase: 'stop' });
      const timer = setTimeout(() => void w.terminate(), 1000);
      await new Promise<void>((r) => w.once('exit', () => r()));
      clearTimeout(timer);
    }
  };
}
