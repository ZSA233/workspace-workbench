import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, statSync, lstatSync, chmodSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { IO_DEFAULTS, emptyIoCount, type IoSnapshot, type IoSettings, type IoDetail, type IoGroup, type IoCount, type IoContext } from '../../shared/io-activity.ts';
import { withoutIo, type IoEvent, type IoSink, type IoFileCounter } from './context.ts';
const MINUTE = 60000;
const FLUSH_MS = 5000;
const counts = ['actual', 'failures', 'reused', 'joined', 'durationMs', 'queueMs', 'bytes', 'knownBytes'] as const;
const add = (a: IoCount, b: IoCount) => { for (const k of counts)
    a[k] += b[k]; };
export function ioStorePath() { const home = process.env.PASEO_HOME?.replace(/^~(?=\/|$)/, homedir()) || join(homedir(), '.paseo'); return join(process.env.WORKBENCH_IO_ROOT || resolve(home, 'workbench'), 'io-activity.sqlite'); }
/** One-shot buffered writes. No timer exists when there are no pending records. */
export class IoStore implements IoSink {
    private db?: DatabaseSync;
    private timer?: ReturnType<typeof setTimeout>;
    private pending = new Map<string, IoGroup & {
        minute: number;
    }>();
    private details = new Map<string, IoDetail>();
    private coverageFrom = 0;
    private coverageTo = 0;
    private lastFlush = 0;
    private lastPrune = 0;
    private rowsSincePrune = 0;
    private bufferGeneration = 0;
    private fileCounters = new WeakMap<IoContext, Map<string, IoFileCounter>>();
    private settingsAt = 0;
    private closed = false;
    private activeFrom = 0;
    private coverageRow?: number;
    private settings: IoSettings = { ...IO_DEFAULTS };
    private dropped = 0;
    private sampledOut = 0;
    private flushes = 0;
    private writeMs = 0;
    private error?: string;
    readonly path: string;
    private clock: () => number;
    constructor(path = ioStorePath(), clock = Date.now) { this.path = resolve(path); this.clock = clock; this.activeFrom = clock(); this.coverageFrom = this.activeFrom; }
    private open() {
        if (this.db)
            return this.db;
        mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
        try {
            if (!lstatSync(this.path).isFile())
                throw Error('recording_path_invalid');
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
                throw error;
        }
        const db = new DatabaseSync(this.path);
        try {
            db.exec('PRAGMA busy_timeout=25');
            const application = (db.prepare('PRAGMA application_id').get() as any).application_id;
            const version = (db.prepare('PRAGMA user_version').get() as any).user_version;
            if (application && application !== 0x5742494f || version > 1)
                throw Error('recording_database_unrecognized');
            if (!application) {
                const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as any[];
                const owned = new Set(['settings', 'groups', 'details', 'coverage', 'losses', 'overhead']);
                if (tables.some(row => !owned.has(row.name)) || tables.length > 0 && !['groups','details','coverage'].every(name=>tables.some(row=>row.name===name)))
                    throw Error('recording_database_unrecognized');
            }
            if(!application)db.exec('PRAGMA application_id=1463961935');
            if(!version)db.exec('PRAGMA user_version=1');
            chmodSync(this.path, 0o600);
            db.exec('PRAGMA busy_timeout=25; PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode=DELETE; PRAGMA secure_delete=OFF;');
            db.exec(`CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS groups(minute INTEGER, project TEXT, kind TEXT, operation TEXT, source TEXT, trigger TEXT, actual INTEGER, failures INTEGER, reused INTEGER, joined INTEGER, durationMs REAL, queueMs REAL, bytes REAL, knownBytes INTEGER, PRIMARY KEY(minute,project,kind,operation,source,trigger));
CREATE TABLE IF NOT EXISTS details(id TEXT PRIMARY KEY, at INTEGER, project TEXT, value TEXT);
CREATE TABLE IF NOT EXISTS coverage(id INTEGER PRIMARY KEY, start INTEGER, end INTEGER);
CREATE INDEX IF NOT EXISTS details_at ON details(at);
CREATE TABLE IF NOT EXISTS losses(start INTEGER,end INTEGER);
CREATE TABLE IF NOT EXISTS overhead(id INTEGER PRIMARY KEY CHECK(id=1), dropped INTEGER, sampledOut INTEGER, flushes INTEGER, writeMs REAL);`);
            db.exec(`PRAGMA max_page_count=${Math.floor(this.settings.maxBytes / 4096)}`);
            this.db = db;
            return db;
        }
        catch (error) {
            db.close();
            throw error;
        }
    }
    private readSettings() { const now = this.clock(); if (now - this.settingsAt < FLUSH_MS)
        return; try {
        const row = this.open().prepare('SELECT value FROM settings WHERE id=1').get() as any;
        const previous = this.settings.enabled;
        this.settings = { ...IO_DEFAULTS, ...(row ? JSON.parse(row.value) : {}) };
        if (previous !== this.settings.enabled) {
            this.coverageFrom = this.activeFrom = now;
            this.coverageRow = undefined;
        }
        this.settingsAt = now;
        this.db?.exec(`PRAGMA max_page_count=${Math.floor(this.settings.maxBytes / 4096)}`);
    }
    catch {
        this.settingsAt = now;
        this.error = 'recording_unavailable';
    } }
    private scheduleFlush() {
        if (!this.timer) {
            this.timer = setTimeout(() => this.flush(), FLUSH_MS);
            this.timer.unref();
        }
    }
    /** Ordinary file calls update the same minute bucket directly. No event JSON,
     * UUID, detail object or per-call SQLite access is needed on this hot path.
     * Timing stays exact and cheap, so historical duration semantics stay valid. */
    fileCounter(context: IoContext, operation: string): IoFileCounter | null | undefined {
        if (this.closed) return null;
        this.readSettings();
        if (!this.settings.enabled) return null;
        if (this.settings.detailUntil > this.clock()) return undefined;
        let operations = this.fileCounters.get(context);
        if (!operations) this.fileCounters.set(context, operations = new Map());
        let counter = operations.get(operation);
        if (counter) return counter;
        let generation = -1, minute = -1, group: (IoGroup & {minute:number}) | undefined, summary: IoDetail | undefined;
        counter = (durationMs, error, bytes) => {
            if (this.closed || !this.settings.enabled) return;
            const now = this.clock(), bucket = Math.floor(now / MINUTE) * MINUTE;
            if (generation !== this.bufferGeneration || minute !== bucket || !group) {
                minute = bucket; generation = this.bufferGeneration;
                const key = JSON.stringify([minute,context.project,'file',operation,context.source,context.trigger]);
                group = this.pending.get(key);
                if (!group) {
                    if (this.pending.size >= 512) { this.dropped++; this.scheduleFlush(); return; }
                    group = {minute,project:context.project,kind:'file',operation,source:context.source,trigger:context.trigger,...emptyIoCount()};
                    this.pending.set(key,group);
                }
                const detailKey=JSON.stringify([context.id,context.workspace,context.repository,'file',operation,undefined]);
                summary=this.details.get(detailKey);
                if(!summary && this.details.size<256) {
                    summary={...context,at:now,kind:'file',operation,aggregate:true,consumers:[context.source],...emptyIoCount()};
                    this.details.set(detailKey,summary);
                }
            }
            if (!this.coverageFrom) this.coverageFrom = now;
            this.coverageTo = now;
            group.actual++; group.durationMs += durationMs;
            if (error) group.failures++;
            if (bytes !== undefined && Number.isFinite(bytes)) { group.knownBytes++; group.bytes += Math.max(0,bytes); }
            if(summary) {
                summary.at=now;summary.actual++;summary.durationMs+=durationMs;
                if(error) {summary.failures++;summary.error=String((error as any)?.code||'failed').replace(/[^a-zA-Z0-9_-]/g,'').slice(0,64);}
                if(bytes!==undefined&&Number.isFinite(bytes)){summary.knownBytes++;summary.bytes+=Math.max(0,bytes);}
            } else this.sampledOut++;
            this.scheduleFlush();
        };
        // Adapter signatures are finite; bound unknown callers as well.
        if (operations.size < 64) operations.set(operation,counter);
        return counter;
    }
    record(e: IoEvent) {
        if (this.closed)
            return;
        withoutIo(() => {
            this.readSettings();
            if (!this.settings.enabled)
                return;
            const now = this.clock();
            if (!this.coverageFrom)
                this.coverageFrom = now;
            this.coverageTo = now;
            const minute = Math.floor(e.at / MINUTE) * MINUTE;
            const key = JSON.stringify([minute, e.project, e.kind, e.operation, e.source, e.trigger]);
            let g = this.pending.get(key);
            if (!g) {
                if (this.pending.size >= 512) {
                    this.dropped++;
                    return;
                }
                g = { minute, project: e.project, kind: e.kind, operation: e.operation, source: e.source, trigger: e.trigger, ...emptyIoCount() };
                this.pending.set(key, g);
            }
            const count: IoCount = { ...emptyIoCount(), actual: e.disposition ? 0 : 1, failures: e.error ? 1 : 0, reused: e.disposition === 'reused' ? 1 : 0, joined: e.disposition === 'joined' ? 1 : 0, durationMs: e.durationMs, queueMs: e.queueMs, bytes: e.bytes || 0, knownBytes: e.bytes === undefined ? 0 : 1 };
            add(g, count);
            const sampleId = this.settings.detailUntil > now ? String(Math.floor(e.at / 100)) : undefined;
            const detailKey = JSON.stringify([e.producer || e.id,e.workspace,e.repository, e.kind, e.operation, sampleId]);
            let d = this.details.get(detailKey);
            if (!d && this.details.size < 256) {
                d = { id: e.producer || e.id, at: e.at, source: e.source, trigger: e.trigger, project: e.project, projectName: e.projectName, workspace: e.workspace, repository: e.repository, kind: e.kind, operation: e.operation, sampleId, consumers: [], ...emptyIoCount() };
                this.details.set(detailKey, d);
            }
            if (d) {
                add(d, count);
                d.at = e.at;
                if (e.error)
                    d.error = e.error;
                if (!d.consumers.includes(e.source) && d.consumers.length < 8)
                    d.consumers.push(e.source);
            }
            else
                this.sampledOut++;
            this.scheduleFlush();
        });
    }
    flush() {
        if (this.timer)
            clearTimeout(this.timer);
        this.timer = undefined;
        if (!this.pending.size && !this.dropped && !this.sampledOut)
            return;
        const started = performance.now();
        const groups = [...this.pending.values()], details = [...this.details.values()];
        this.pending.clear();
        this.details.clear();
        this.bufferGeneration++;
        withoutIo(() => {
            let transaction = false;
            try {
                const db = this.open();
                db.exec('BEGIN IMMEDIATE');
                transaction = true;
                const stmt = db.prepare(`INSERT INTO groups VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(minute,project,kind,operation,source,trigger) DO UPDATE SET ${counts.map(k => `${k}=${k}+excluded.${k}`).join(',')}`);
                for (const g of groups)
                    stmt.run(g.minute, g.project, g.kind, g.operation, g.source, g.trigger, ...counts.map(k => g[k]));
                // Representative details are bounded; detailed mode retains more roots, never contents/argv.
                const existingDetail = db.prepare('SELECT value FROM details WHERE id=?');
                const detailStmt = db.prepare('INSERT OR REPLACE INTO details VALUES(?,?,?,?)');
                for (const d of details) {
                    const key = JSON.stringify([d.id,d.workspace,d.repository, d.kind, d.operation, d.sampleId]);
                    const old = existingDetail.get(key);
                    if (old) {
                        try {
                            const previous = JSON.parse(String(old.value)) as IoDetail;
                            add(d, previous);
                            d.consumers = [...new Set([...previous.consumers, ...d.consumers])].slice(0, 8);
                        }
                        catch { }
                    }
                    detailStmt.run(key, d.at, d.project, JSON.stringify(d));
                }
                const now = this.clock();
                if (this.coverageFrom) {
                    if (this.coverageRow)
                        db.prepare('UPDATE coverage SET end=? WHERE id=?').run(this.coverageTo, this.coverageRow);
                    else
                        this.coverageRow = Number(db.prepare('INSERT INTO coverage(start,end) VALUES(?,?)').run(this.coverageFrom, this.coverageTo).lastInsertRowid);
                    this.coverageFrom = this.coverageTo;
                }
                this.rowsSincePrune += groups.length;
                if (now - this.lastPrune >= MINUTE || this.rowsSincePrune >= Math.max(64,Math.floor(this.settings.maxBytes / 16384)))
                    this.prune(db, now);
                const elapsed = performance.now() - started;
                db.prepare('INSERT INTO overhead VALUES(1,?,?,1,?) ON CONFLICT(id) DO UPDATE SET dropped=dropped+excluded.dropped,sampledOut=sampledOut+excluded.sampledOut,flushes=flushes+1,writeMs=writeMs+excluded.writeMs').run(this.dropped, this.sampledOut, elapsed);
                db.exec('COMMIT');
                transaction = false;
                this.dropped = 0;
                this.sampledOut = 0;
                this.flushes++;
                this.writeMs += elapsed;
                this.lastFlush = now;
                this.error = undefined;
            }
            catch {
                if (transaction)
                    try {
                        this.db?.exec('ROLLBACK');
                    }
                    catch { }
                this.dropped += groups.reduce((n, g) => n + g.actual + g.reused + g.joined, 0);
                this.error = 'recording_busy_or_full';
                this.coverageRow = undefined;
                this.coverageFrom = this.clock();
            }
        });
    }
    private prune(db: DatabaseSync, now: number) {
        const cutoff = now - this.settings.retentionDays * 86400000;
        db.prepare('DELETE FROM groups WHERE minute<?').run(cutoff);
        db.prepare('DELETE FROM details WHERE at<?').run(cutoff);
        db.prepare('DELETE FROM coverage WHERE end<?').run(cutoff);
        const groupLimit = Math.max(256, Math.floor(this.settings.maxBytes / 4096));
        const evicted = db.prepare('SELECT MIN(minute) AS start, MAX(minute) AS end, SUM(actual+reused+joined) AS count FROM (SELECT minute,actual,reused,joined FROM groups ORDER BY minute DESC,rowid DESC LIMIT -1 OFFSET ?)').get(groupLimit) as any;
        if (evicted?.count) {
            this.dropped += evicted.count;
            db.prepare('INSERT INTO losses VALUES(?,?)').run(evicted.start, evicted.end + MINUTE);
        }
        db.prepare('DELETE FROM groups WHERE rowid IN(SELECT rowid FROM groups ORDER BY minute DESC,rowid DESC LIMIT -1 OFFSET ?)').run(groupLimit);
        db.prepare('DELETE FROM details WHERE id IN(SELECT id FROM details ORDER BY at DESC LIMIT -1 OFFSET ?)').run(this.settings.detailUntil > now ? Math.min(4000, Math.floor(groupLimit / 2)) : Math.min(500, Math.floor(groupLimit / 4)));
        db.prepare('DELETE FROM losses WHERE end<?').run(cutoff);
        db.exec('DELETE FROM losses WHERE rowid IN(SELECT rowid FROM losses ORDER BY end DESC LIMIT -1 OFFSET 512)');
        db.exec('DELETE FROM coverage WHERE id IN(SELECT id FROM coverage ORDER BY end DESC LIMIT -1 OFFSET 2048)');
        if (now - this.lastFlush > 60000)
            db.exec('PRAGMA incremental_vacuum(64)');
        this.lastPrune = now;
        this.rowsSincePrune = 0;
    }
    update(input: Partial<IoSettings>) {
        return withoutIo(() => {
            this.flush();
            this.readSettings();
            const now = this.clock();
            const next = { ...this.settings, ...input };
            if (typeof next.enabled !== 'boolean' || ![1, 3, 7, 14].includes(next.retentionDays) || ![4, 8, 16, 32].map(n => n * 1024 * 1024).includes(next.maxBytes) || !Number.isFinite(next.detailUntil) || next.detailUntil < 0 || next.detailUntil > now + 600000)
                throw Error('io_settings_invalid');
            const db = this.open();
            db.prepare('INSERT OR REPLACE INTO settings VALUES(1,?)').run(JSON.stringify(next));
            this.settings = next;
            this.settingsAt = now;
            this.coverageFrom = this.activeFrom = now;
            this.coverageRow = undefined;
            this.prune(db, now);
            db.exec(`PRAGMA incremental_vacuum; PRAGMA max_page_count=${Math.floor(next.maxBytes / 4096)}`);
            return next;
        });
    }
    snapshot(project?: string, windowMinutes = 15): IoSnapshot {
        return withoutIo(() => {
            this.flush();
            this.readSettings();
            const now = this.clock(), from = now - Math.max(1, Math.min(1440, windowMinutes)) * MINUTE;
            const db = this.open();
            const where = project ? ' AND project=?' : '', args = project ? [Math.floor(from / MINUTE) * MINUTE, project] : [Math.floor(from / MINUTE) * MINUTE];
            const raw = db.prepare(`SELECT * FROM groups WHERE minute>=?${where} ORDER BY minute DESC LIMIT 20000`).all(...args) as any[];
            const groups = new Map<string, IoGroup>(), totals = emptyIoCount(), minuteCounts = new Map<number, IoCount>();
            for (const row of raw) {
                const key = JSON.stringify([row.kind, row.operation, row.source, row.trigger, row.project]);
                let g = groups.get(key);
                if (!g) {
                    g = { kind: row.kind, operation: row.operation, source: row.source, trigger: row.trigger, project: row.project, ...emptyIoCount() };
                    groups.set(key, g);
                }
                add(g, row);
                add(totals, row);
                const m = minuteCounts.get(row.minute) || emptyIoCount();
                add(m, row);
                minuteCounts.set(row.minute, m);
            }
            const coverage = (db.prepare('SELECT start AS "from",end AS "to" FROM coverage WHERE end>=? ORDER BY start').all(from) as {
                from: number;
                to: number;
            }[]);
            if (this.settings.enabled && this.activeFrom && this.coverageFrom)
                coverage.push({ from: this.coverageFrom, to: now });
            const losses = db.prepare('SELECT start,end FROM losses WHERE end>=?').all(from) as {
                start: number;
                end: number;
            }[];
            const minutes: IoSnapshot['minutes'] = [];
            const lostMinutes = new Set<number>();
            for (let at = Math.floor(from / MINUTE) * MINUTE; at <= now; at += MINUTE) {
                const intervals = coverage.filter(c => c.to >= at && c.from < at + MINUTE).map(c => ({ from: Math.max(c.from, at), to: Math.min(c.to, at + MINUTE) })).sort((a, b) => a.from - b.from);
                let end = at, coveredMs = 0;
                for (const c of intervals) {
                    coveredMs += Math.max(0, c.to - Math.max(end, c.from));
                    end = Math.max(end, c.to);
                }
                const count = minuteCounts.get(at);
                const lost=losses.some(l => l.start < at + MINUTE && l.end > at);
                if(lost)lostMinutes.add(at);
                minutes.push({ at, actual: lost ? null : count?.actual ?? (coveredMs >= 59000 ? 0 : null), failures: count?.failures || 0, coveredMs });
            }
            const byKind = new Map<string,Map<number,number>>();
            for (const row of raw) {
                let buckets=byKind.get(row.kind);
                if(!buckets)byKind.set(row.kind,buckets=new Map());
                buckets.set(row.minute,(buckets.get(row.minute)||0)+row.actual);
            }
            const series: IoSnapshot['series'] = Object.fromEntries([...byKind].map(([kind,buckets])=>[kind,
                minutes.map(m=>({at:m.at,actual:lostMinutes.has(m.at)?null:buckets.get(m.at)??(m.coveredMs>=59000?0:null)}))]));
            const details = (db.prepare(`SELECT value FROM details WHERE at>=?${where} ORDER BY at DESC LIMIT 300`).all(...(project ? [from, project] : [from])) as any[]).flatMap(r => { try {
                return [JSON.parse(r.value) as IoDetail];
            }
            catch {
                return [];
            } });
            const overhead = db.prepare('SELECT * FROM overhead WHERE id=1').get() as any;
            let bytes = 0;
            try {
                bytes = Number(statSync(this.path).size);
            }
            catch { }
            return { protocol: 1, at: now, from, project, settings: this.settings, totals, peak: Math.max(0, ...[...minuteCounts.values()].map(m => m.actual)), groups: [...groups.values()].sort((a, b) => b.actual - a.actual), details, minutes, series, coverage, storage: { bytes, limit: this.settings.maxBytes, dropped: (overhead?.dropped || 0) + this.dropped, sampledOut: (overhead?.sampledOut || 0) + this.sampledOut, flushes: overhead?.flushes || 0, writeMs: overhead?.writeMs || 0, pending: this.pending.size, ...(this.error ? { error: this.error } : {}) } };
        });
    }
    exportRecords(project?: string) {
        return withoutIo(()=>{
            this.flush();this.readSettings();const db=this.open(),at=this.clock();
            const from=at-this.settings.retentionDays*86400_000;
            const where=project?' AND project=?':'';
            const args=project?[from,project]:[from];
            const groups=db.prepare(`SELECT * FROM groups WHERE minute>=?${where} ORDER BY minute`).all(...args);
            const details=(db.prepare(`SELECT value FROM details WHERE at>=?${where} ORDER BY at`).all(...args) as {value:string}[]).map(row=>JSON.parse(row.value));
            const coverage=db.prepare('SELECT start,end FROM coverage WHERE end>=? ORDER BY start').all(from);
            return {protocol:1,format:'workbench-io-export',at,from,project,settings:this.settings,groups,details,coverage};
        });
    }
    close() { if (this.closed)
        return; this.flush(); withoutIo(() => { try {
        if (this.settings.enabled && this.coverageFrom) {
            if (this.coverageRow)
                this.open().prepare('UPDATE coverage SET end=? WHERE id=?').run(this.clock(), this.coverageRow);
            else
                this.open().prepare('INSERT INTO coverage(start,end) VALUES(?,?)').run(this.coverageFrom, this.clock());
        }
    }
    catch { } }); this.closed = true; this.db?.close(); this.db = undefined; }
}
let shared: IoStore | undefined;
export function sharedIoStore(path?: string) { return shared ||= new IoStore(path); }
export function closeIoStore() { shared?.close(); shared = undefined; }
