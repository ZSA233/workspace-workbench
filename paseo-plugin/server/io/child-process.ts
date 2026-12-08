import * as cp from 'node:child_process';
import { basename } from 'node:path';
import { startIo } from './context.ts';
export * from 'node:child_process';
/** Lifecycle spawns outside the finite command runner. No argv or output logging. */
export const spawn: typeof cp.spawn = ((...args: any[]) => { const end = startIo('process', basename(String(args[0]))); try {
    const child = (cp.spawn as any)(...args);
    child.once('spawn', () => end());
    child.once('error', (e: unknown) => end(e));
    return child;
}
catch (error) {
    end(error);
    throw error;
} }) as typeof cp.spawn;
