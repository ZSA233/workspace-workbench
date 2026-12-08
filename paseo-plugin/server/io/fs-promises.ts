/** Explicit adapters for Workbench-owned file APIs. Native internals are not patched. */
import * as fs from 'node:fs/promises';
import { ioAsync, startIo } from './context.ts';
export * from 'node:fs/promises';
function bytes(value: unknown): number | undefined { return Buffer.isBuffer(value) ? value.length : typeof (value as any)?.bytesRead === 'number' ? (value as any).bytesRead : typeof (value as any)?.bytesWritten === 'number' ? (value as any).bytesWritten : undefined; }
function wrap<T extends (...args: any[]) => Promise<any>>(name: string, fn: T): T { return ((...args: any[]) => ioAsync('file', name, () => fn(...args), /read|write/i.test(name) ? bytes : undefined)) as T; }
export const access = wrap('access', fs.access), stat = wrap('stat', fs.stat), lstat = wrap('lstat', fs.lstat), realpath = wrap('realpath', fs.realpath), readlink = wrap('readlink', fs.readlink), readdir = wrap('readdir', fs.readdir), readFile = wrap('readFile', fs.readFile), writeFile = wrap('writeFile', fs.writeFile), appendFile = wrap('appendFile', fs.appendFile), mkdir = wrap('mkdir', fs.mkdir), mkdtemp = wrap('mkdtemp', fs.mkdtemp), rename = wrap('rename', fs.rename), unlink = wrap('unlink', fs.unlink), rm = wrap('rm', fs.rm), link = wrap('link', fs.link), symlink = wrap('symlink', fs.symlink), copyFile = wrap('copyFile', fs.copyFile), chmod = wrap('chmod', fs.chmod), statfs = wrap('statfs', fs.statfs);
export const open: typeof fs.open = async (...args: Parameters<typeof fs.open>) => {
    const handle = await ioAsync('file', 'open', () => fs.open(...args));
    return new Proxy(handle, { get(target, key) {
            const value = Reflect.get(target, key, target);
            if (typeof value !== 'function')
                return value;
            if (key === 'createReadStream')
                return (...params: any[]) => { const done = startIo('file', 'handle.readStream'); try {
                    const stream = value.apply(target, params);
                    stream.once('close', () => done(stream.errored, stream.bytesRead));
                    return stream;
                }
                catch (error) {
                    done(error);
                    throw error;
                } };
            if (typeof key === 'string' && ['read', 'readv', 'readFile', 'write', 'writev', 'writeFile', 'appendFile', 'stat', 'sync', 'datasync', 'truncate', 'chmod', 'close'].includes(key))
                return (...params: any[]) => ioAsync('file', `handle.${key}`, () => value.apply(target, params), /read|write/i.test(key) ? bytes : undefined);
            return value.bind(target);
        } });
};
export const opendir: typeof fs.opendir = async (...args: Parameters<typeof fs.opendir>) => {
    const dir = await ioAsync('file', 'opendir', () => fs.opendir(...args));
    // Preserve native iterator semantics, including automatic close on break.
    const read = () => ioAsync('file', 'directory.read', () => dir.read());
    return new Proxy(dir, { get(target, key) {
            if (key === Symbol.asyncIterator)
                return async function* () { try {
                    let entry;
                    while ((entry = await read()))
                        yield entry;
                }
                finally {
                    try {
                        await ioAsync('file', 'directory.close', () => dir.close());
                    }
                    catch (error) {
                        if ((error as any).code !== 'ERR_DIR_CLOSED')
                            throw error;
                    }
                } };
            const value = Reflect.get(target, key, target);
            return typeof value === 'function' ? value.bind(target) : value;
        } });
};
