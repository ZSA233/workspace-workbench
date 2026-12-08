import * as sqlite from 'node:sqlite';
import { startIo } from './context.ts';
export * from 'node:sqlite';
export type DatabaseSync = sqlite.DatabaseSync;
/** Counts statements issued by business stores; never SQL text, bindings or rows. */
export const DatabaseSync: typeof sqlite.DatabaseSync = new Proxy(sqlite.DatabaseSync, { construct(target, args, newTarget) {
        const end = startIo('file', 'SQLite.open');
        let db: sqlite.DatabaseSync;
        try {
            db = Reflect.construct(target, args, newTarget);
            end();
        }
        catch (error) {
            end(error);
            throw error;
        }
        return new Proxy(db, { get(database, key) {
                const value = Reflect.get(database, key, database);
                if (typeof value !== 'function')
                    return value;
                if (key === 'prepare')
                    return (...params: any[]) => { const stmt = value.apply(database, params); return new Proxy(stmt, { get(statement, method) { const fn = Reflect.get(statement, method, statement); if (typeof fn !== 'function')
                            return fn; if (['run', 'get', 'all'].includes(String(method)))
                            return (...bindings: any[]) => { const done = startIo('file', `SQLite.${String(method)}`); try {
                                const result = fn.apply(statement, bindings);
                                done();
                                return result;
                            }
                            catch (error) {
                                done(error);
                                throw error;
                            } }; return fn.bind(statement); } }); };
                if (key === 'exec' || key === 'close')
                    return (...params: any[]) => { const done = startIo('file', `SQLite.${String(key)}`); try {
                        const result = value.apply(database, params);
                        done();
                        return result;
                    }
                    catch (error) {
                        done(error);
                        throw error;
                    } };
                return value.bind(database);
            } });
    } });
