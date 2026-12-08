import * as fs from 'node:fs';
import { startIo } from './context.ts';
export * from 'node:fs';
function wrap<T extends (...args: any[]) => any>(name: string, fn: T): T { return ((...args: any[]) => { const end = startIo('file', name); try {
    const result = fn(...args);
    const bytes = /read|write/i.test(name) ? Buffer.isBuffer(result) ? result.length : typeof result === 'number' ? result : undefined : undefined;
    end(undefined, bytes);
    return result;
}
catch (error) {
    end(error);
    throw error;
} }) as T; }
export const accessSync = wrap('access', fs.accessSync);
export const existsSync = wrap('exists', fs.existsSync), statSync = wrap('stat', fs.statSync), lstatSync = wrap('lstat', fs.lstatSync), realpathSync = wrap('realpath', fs.realpathSync), readlinkSync = wrap('readlink', fs.readlinkSync), readdirSync = wrap('readdir', fs.readdirSync), readFileSync = wrap('readFile', fs.readFileSync), writeFileSync = wrap('writeFile', fs.writeFileSync), appendFileSync = wrap('appendFile', fs.appendFileSync), mkdirSync = wrap('mkdir', fs.mkdirSync), mkdtempSync = wrap('mkdtemp', fs.mkdtempSync), renameSync = wrap('rename', fs.renameSync), unlinkSync = wrap('unlink', fs.unlinkSync), rmSync = wrap('rm', fs.rmSync), linkSync = wrap('link', fs.linkSync), symlinkSync = wrap('symlink', fs.symlinkSync), copyFileSync = wrap('copyFile', fs.copyFileSync), chmodSync = wrap('chmod', fs.chmodSync), openSync = wrap('open', fs.openSync), closeSync = wrap('close', fs.closeSync), fstatSync = wrap('handle.stat', fs.fstatSync), fsyncSync = wrap('handle.sync', fs.fsyncSync), readSync = wrap('handle.read', fs.readSync), writeSync = wrap('handle.write', fs.writeSync);
// Observe stream completion without adding a data listener or changing backpressure.
export const createReadStream: typeof fs.createReadStream = (...args) => { const end = startIo('file', 'readStream'); try {
    const stream = fs.createReadStream(...args);
    stream.once('close', () => end(stream.errored, stream.bytesRead));
    return stream;
}
catch (error) {
    end(error);
    throw error;
} };
export const watch: typeof fs.watch = ((...args: any[]) => { const end = startIo('file', 'watch.subscribe'); try {
    const watcher = (fs.watch as any)(...args);
    end();
    return new Proxy(watcher, { get(target, key) { const value = Reflect.get(target, key, target); if (key === 'close')
            return () => { const done = startIo('file', 'watch.close'); try {
                const result = value.call(target);
                done();
                return result;
            }
            catch (error) {
                done(error);
                throw error;
            } }; return typeof value === 'function' ? value.bind(target) : value; } });
}
catch (error) {
    end(error);
    throw error;
} }) as typeof fs.watch;
