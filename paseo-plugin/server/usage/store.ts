import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { usageHealth, type ReadFailure } from './health.ts';
import { digest } from './quota.ts';
import type { SourceStamp } from './queue.ts';
import { basename, dirname } from 'node:path';
import { count, type Quota, type Totals, type UsageInput, type UsageResult } from '../../shared/usage.ts';

import { appendUsage, metrics, repairUsageBatch, type Correction } from './rollups.ts';
import { add, empty, scopeWhere, UsageSelection } from './selection.ts';
export { empty } from './selection.ts';
export { day, hour } from './rollups.ts';
export type Session = {
  id: string;
  project: string;
  workspace: string;
  wid: string;
  name: string;
  provider: string;
  agents: string[];
  title?: string;
  projectName?: string;
};
export type Event = Totals & { at: number; model: string; vendor: string };
const schema =
  'sid TEXT,at INTEGER,model TEXT,vendor TEXT,input INTEGER,output INTEGER,read INTEGER,write INTEGER,reason INTEGER';
function projectLabel(project: string) {
  if (!project) return '未归属';
  const dir = dirname(project);
  return basename(dir) === '.workspace-workbench' ? basename(dirname(dir)) : dir === '.' ? project : basename(dir);
}
export class UsageStore {
  db: DatabaseSync;
  cache = new Map<string, UsageResult>();
  // Session titles are presentation-only and can contain user text. Never persist them.
  private titles = new Map<string, string>();
  private failures = new Map<string, ReadFailure>();
  private dataVersion?: number;
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    if (path !== ':memory:') chmodSync(path, 0o600);
    this.db.exec(`PRAGMA busy_timeout=1500; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
 CREATE TABLE IF NOT EXISTS usage_sessions(id TEXT PRIMARY KEY,project TEXT,workspace TEXT,wid TEXT,name TEXT,provider TEXT);
 CREATE TABLE IF NOT EXISTS usage_refs(sid TEXT PRIMARY KEY,projectKey TEXT,projectName TEXT,sessionKey TEXT);
 CREATE TABLE IF NOT EXISTS usage_responses(sid TEXT, response TEXT, PRIMARY KEY(sid,response)) WITHOUT ROWID;
 CREATE TEMP TABLE response_stage(sid TEXT, response TEXT, PRIMARY KEY(sid,response)) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS projects ON usage_sessions(project,wid);
 CREATE TABLE IF NOT EXISTS aliases(agent TEXT,sid TEXT,PRIMARY KEY(agent,sid));
 CREATE TABLE IF NOT EXISTS usage_sources(sid TEXT PRIMARY KEY,state TEXT);
 CREATE TABLE IF NOT EXISTS usage_events(${schema});
 CREATE INDEX IF NOT EXISTS times ON usage_events(sid,at);
 CREATE TABLE IF NOT EXISTS usage_hourly(${schema},PRIMARY KEY(sid,at,model)) WITHOUT ROWID;
 CREATE TABLE IF NOT EXISTS usage_daily(${schema},PRIMARY KEY(sid,at,model)) WITHOUT ROWID;
 CREATE TABLE IF NOT EXISTS usage_sync_state(sid TEXT PRIMARY KEY,status TEXT,updated INTEGER);
 CREATE TABLE IF NOT EXISTS quota_snapshots(k TEXT,at INTEGER,snapshot TEXT,PRIMARY KEY(k,at));
 CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT);
 CREATE TEMP TABLE staged(${schema});
 CREATE TEMP TABLE quota_stage(sid TEXT,k TEXT,at INTEGER,snapshot TEXT,PRIMARY KEY(sid,k,at));`);
    const missing = this.db
      .prepare('SELECT id,project FROM usage_sessions WHERE id NOT IN (SELECT sid FROM usage_refs)')
      .all();
    if (missing.length)
      this.transaction(() => {
        const insert = this.db.prepare('INSERT OR IGNORE INTO usage_refs VALUES(?,?,?,?)');
        for (const r of missing)
          insert.run(r.id, digest(String(r.project)), projectLabel(String(r.project)), digest(String(r.id)));
      });
  }
  transaction(fn: () => void, invalidate = true) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      fn();
      this.db.exec('COMMIT');
      if (invalidate) this.cache.clear();
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  sessions(rows: Session[]): Session[] {
    if (!rows.length) return [];
    const accepted: Session[] = [];
    const titles = new Map<string, string | undefined>();
    const changes = this.db.prepare('SELECT total_changes() AS n');
    const before = changes.get()!.n;
    const owner = this.db.prepare('SELECT project FROM usage_sessions WHERE id=?');
    const put = this.db.prepare(`INSERT INTO usage_sessions VALUES(?,?,?,?,?,?)
 ON CONFLICT(id) DO UPDATE SET workspace=excluded.workspace,wid=excluded.wid,name=excluded.name,project=excluded.project
 WHERE (project=excluded.project OR project='') AND (project<>excluded.project OR workspace<>excluded.workspace OR wid<>excluded.wid OR name<>excluded.name)`);
    const refs = this.db
      .prepare(`INSERT INTO usage_refs VALUES(?,?,?,?) ON CONFLICT(sid) DO UPDATE SET projectKey=excluded.projectKey,projectName=excluded.projectName
       WHERE (projectKey<>excluded.projectKey OR projectName<>excluded.projectName) AND EXISTS(SELECT 1 FROM usage_sessions WHERE id=? AND project=?)`);
    const alias = this.db.prepare('INSERT OR IGNORE INTO aliases VALUES(?,?)');
    const removePending = this.db.prepare('DELETE FROM usage_sessions WHERE id=? AND project=?');
    const removeRef = this.db.prepare('DELETE FROM usage_refs WHERE sid=?');
    const removeAlias = this.db.prepare('DELETE FROM aliases WHERE agent=? AND sid=?');
    const removeStatus = this.db.prepare('DELETE FROM usage_sync_state WHERE sid=?');
    const status = this.db.prepare("INSERT OR IGNORE INTO usage_sync_state VALUES(?,'pending',0)");
    this.transaction(() => {
      for (const s of rows) {
        const write = put.run(s.id, s.project, s.workspace, s.wid, s.name, s.provider);
        // A rejected cross-project upsert must not attach the new title or
        // agent aliases to the existing project's history.
        if (!write.changes && owner.get(s.id)?.project !== s.project) continue;
        accepted.push(s);
        refs.run(s.id, digest(s.project), s.projectName || projectLabel(s.project), digest(s.id), s.id, s.project);
        if (!s.project) {
          status.run(s.id);
          continue;
        }
        titles.set(s.id, s.title?.slice(0, 100) || undefined);
        for (const id of s.agents) {
          const pending = s.provider + ':pending:' + id;
          if (pending !== s.id && removePending.run(pending, s.project).changes) {
            removeAlias.run(id, pending);
            removeStatus.run(pending);
            removeRef.run(pending);
            titles.set(pending, undefined);
          }
          alias.run(id, s.id);
        }
        status.run(s.id);
      }
    }, false);
    let changed = changes.get()!.n !== before;
    for (const [id, title] of titles) {
      if (this.titles.get(id) === title) continue;
      changed = true;
      if (title) this.titles.set(id, title);
      else this.titles.delete(id);
    }
    if (changed) this.cache.clear();
    return accepted;
  }
  markLegacyCodex(format: number) {
    const changes = this.db
      .prepare(
        `UPDATE usage_sync_state SET status='updating'
       WHERE status IN ('ready','partial') AND sid IN (SELECT sid FROM usage_sources
       WHERE sid LIKE 'codex:%' AND coalesce(CASE WHEN json_valid(state) THEN json_extract(state,'$.format') END,0)<>?)`,
      )
      .run(format);
    if (changes.changes) this.cache.clear();
  }
  indexedCodex(format: number) {
    const indexed = new Map<string, SourceStamp>();
    const rows = this.db.prepare(`
      SELECT s.sid,json_extract(state,'$.file') file,json_extract(state,'$.size') size,json_extract(state,'$.mtime') mtime
      FROM usage_sources s JOIN usage_sync_state u ON u.sid=s.sid
      WHERE s.sid GLOB 'codex:*' AND u.status IN ('ready','partial') AND CASE WHEN json_valid(state) THEN json_extract(state,'$.format') END=?`);
    for (const row of rows.iterate(format)) {
      if (typeof row.file === 'string' && typeof row.size === 'number' && typeof row.mtime === 'number')
        indexed.set(String(row.sid), { file: row.file, size: row.size, mtime: row.mtime });
    }
    return indexed;
  }
  recovered(id: string, partial = false) {
    if (this.db.prepare("SELECT 1 FROM usage_sync_state WHERE sid=? AND status='error'").get(id))
      this.status(id, partial ? 'partial' : 'ready');
  }
  status(id: string, status: string, reason: ReadFailure = 'read') {
    const result = this.db
      .prepare(
        `INSERT INTO usage_sync_state VALUES(?,?,?) ON CONFLICT(sid) DO UPDATE
      SET status=excluded.status,updated=excluded.updated
      WHERE status<>excluded.status OR excluded.status IN ('ready','partial')`,
      )
      .run(id, status, Date.now());
    if (status !== 'error') this.failures.delete(id);
    else if (this.failures.get(id) !== reason) {
      if (this.failures.size >= 2048) this.failures.delete(this.failures.keys().next().value!);
      this.failures.set(id, reason);
      this.cache.clear();
    }
    if (result.changes) this.cache.clear();
  }
  hasSource(id: string) {
    return !!this.db.prepare('SELECT 1 FROM usage_sources WHERE sid=?').get(id);
  }
  checkpoint(id: string) {
    // Compare the exact stored bytes at commit, even when parsing failed or
    // another version wrote a different JSON representation.
    const raw = String(this.db.prepare('SELECT state FROM usage_sources WHERE sid=?').get(id)?.state ?? '');
    if (raw) {
      try {
        const value = JSON.parse(raw);
        if (value && typeof value === 'object' && !Array.isArray(value)) return { raw, value };
      } catch {
        // A damaged cursor forces a verified re-read for this session only.
      }
    }
    return { raw, value: undefined };
  }
  state(id: string) {
    return this.checkpoint(id).value;
  }
  stage(id: string, events: Event[]) {
    const insert = this.db.prepare('INSERT INTO staged VALUES(?,?,?,?,?,?,?,?,?)');
    this.transaction(() => {
      for (const e of events) insert.run(id, e.at, e.model, e.vendor, ...metrics.map((m) => e[m]));
    }, false);
  }
  stageHistory(id: string, values: Quota[]) {
    const insert = this.db.prepare('INSERT OR IGNORE INTO quota_stage VALUES(?,?,?,?)');
    this.transaction(() => {
      for (const q of values) insert.run(id, q.key, q.at, JSON.stringify(q));
    }, false);
  }
  responseFilter(id: string, replace: boolean) {
    const known = this.db.prepare('SELECT 1 FROM usage_responses WHERE sid=? AND response=?');
    const insert = this.db.prepare('INSERT OR IGNORE INTO response_stage VALUES(?,?)');
    return (response: string) => {
      const key = digest(response);
      return (replace || !known.get(id, key)) && !!insert.run(id, key).changes;
    };
  }
  discard(id: string) {
    this.db.prepare('DELETE FROM response_stage WHERE sid=?').run(id);
    this.db.prepare('DELETE FROM staged WHERE sid=?').run(id);
    this.db.prepare('DELETE FROM quota_stage WHERE sid=?').run(id);
  }
  commit(id: string, state: unknown, replace: boolean, partial = false, previous?: string, correction?: Correction) {
    this.transaction(() => {
      // A retiring plugin generation must never replay the same delta.
      if (
        previous !== undefined &&
        (this.db.prepare('SELECT state FROM usage_sources WHERE sid=?').get(id)?.state ?? '') !== previous
      )
        throw Error('usage_snapshot_superseded');
      // A rotated source may still be only a header or contain unverified
      // rows. Keep prior usage and its checkpoint until a replacement is ready.
      if (
        replace &&
        previous !== undefined &&
        this.db.prepare('SELECT 1 FROM usage_events WHERE sid=? LIMIT 1').get(id) &&
        !this.db.prepare('SELECT 1 FROM staged WHERE sid=? LIMIT 1').get(id)
      )
        throw Error('usage_not_ready');
      if (replace)
        for (const tab of ['usage_events', 'usage_hourly', 'usage_daily', 'usage_responses'])
          this.db.prepare('DELETE FROM ' + tab + ' WHERE sid=?').run(id);
      this.db.prepare('INSERT INTO usage_responses SELECT * FROM response_stage WHERE sid=?').run(id);
      appendUsage(this.db, id, correction);
      if (this.setting('quotaStatus') === 'ready')
        this.db
          .prepare('INSERT OR IGNORE INTO quota_snapshots SELECT k,at,snapshot FROM quota_stage WHERE sid=?')
          .run(id);
      this.discard(id);
      this.db.prepare('INSERT OR REPLACE INTO usage_sources VALUES(?,?)').run(id, JSON.stringify(state));
      this.status(id, partial ? 'partial' : 'ready');
    });
  }
  repairRollups() {
    const key = 'codexRollupsV1';
    if (this.setting(key) === 'done') return true;
    let done = false;
    this.transaction(() => {
      const after = this.setting(key);
      const next = after === 'done' ? after : repairUsageBatch(this.db, after);
      if (next !== after) this.set(key, next);
      done = next === 'done';
    });
    return done;
  }
  setting(key: string) {
    return String(this.db.prepare('SELECT v FROM settings WHERE k=?').get(key)?.v ?? '');
  }
  set(key: string, value: string) {
    const result = this.db
      .prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v WHERE v IS NOT excluded.v')
      .run(key, value);
    if (result.changes) this.cache.clear();
  }
  saveQuotas(values: Quota[], status: string) {
    this.transaction(() => {
      if (status === 'ready') {
        this.set('quotas', JSON.stringify(values));
        const put = this.db.prepare('INSERT OR REPLACE INTO quota_snapshots VALUES(?,?,?)');
        for (const q of values)
          if (q.stable && q.remaining != null && q.status === 'available') put.run(q.key, q.at, JSON.stringify(q));
      }
      if (status === 'disabled') this.set('quotas', '[]');
      this.set('quotaStatus', status);
    });
  }
  query(q: UsageInput): UsageResult {
    // A retiring and a new plugin generation may briefly share this database.
    // data_version changes only for commits made by a different connection.
    const version = Number(this.db.prepare('PRAGMA data_version').get()!.data_version);
    if (version !== this.dataVersion) {
      if (this.dataVersion !== undefined) this.failures.clear();
      this.dataVersion = version;
      this.cache.clear();
    }
    const cacheKey = JSON.stringify(q),
      hit = this.cache.get(cacheKey);
    if (hit) return hit;
    const providers = this.setting('providers');
    const enabled = providers
      ? " AND provider IN (SELECT value FROM json_each((SELECT v FROM settings WHERE k='providers')))"
      : '';
    const result: UsageResult = {
      total: empty(),
      rows: [],
      trend: [],
      more: false,
      session: null,
      workspace: null,
      quotas: JSON.parse(this.setting('quotas') || '[]'),
      history: [],
      ...usageHealth(this.db, scopeWhere(q), enabled, this.setting('syncError') === '1', this.failures),
      quotaStatus: this.setting('quotaStatus') || 'pending',
    };
    if (q.action === 'overview') {
      const s = this.db
        .prepare('SELECT id FROM usage_sessions JOIN aliases ON sid=id WHERE project=? AND agent=?' + enabled)
        .all(q.projectConfig, q.agentId || '');
      if (s.length === 1) {
        result.sessionKey = String(s[0].id);
        result.session = this.db.prepare('SELECT sum(input+output) n FROM usage_daily WHERE sid=?').get(s[0].id)!.n as
          | number
          | null;
      }
      const w = this.db
        .prepare('SELECT DISTINCT workspace FROM usage_sessions WHERE project=? AND wid=?' + enabled)
        .all(q.projectConfig, q.workspaceId || '');
      if (w.length === 1) {
        result.workspaceKey = String(w[0].workspace);
        const total = new UsageSelection(
          this.db,
          { ...q, filters: { workspace: result.workspaceKey } },
          enabled,
        ).rows();
        if (total.length) result.workspace = total.reduce((n, r) => n + count(r), 0);
      }
    } else if (q.action === 'history') {
      if (result.quotas.some((v) => v.key === q.quotaKey && v.stable)) {
        const rows = this.db
          .prepare('SELECT snapshot FROM quota_snapshots WHERE k=? ORDER BY at DESC LIMIT 61 OFFSET ?')
          .all(q.quotaKey!, q.offset || 0);
        result.more = rows.length > 60;
        result.history = rows.slice(0, 60).map((r) => JSON.parse(String(r.snapshot)));
      }
    } else this.aggregate(q, result, enabled);
    if (result.trend.length > 2048) return result;
    if (this.cache.size >= 48) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(cacheKey, result);
    return result;
  }
  private aggregate(q: UsageInput, out: UsageResult, enabled: string) {
    const selection = new UsageSelection(this.db, q, enabled);
    const rows = selection.rows().sort((a, b) => count(b) - count(a) || a.key.localeCompare(b.key));
    for (const r of rows) {
      add(out.total, r);
      if (q.scope !== 'host' && q.group === 'session' && this.titles.has(r.key))
        r.label = this.titles.get(r.key) + ' · ' + r.label;
    }
    const offset = q.offset || 0;
    const page = q.action === 'models' ? 200 : 30;
    out.rows = rows.slice(offset, offset + page);
    out.more = offset + page < rows.length;
    if (q.action !== 'models') out.trend = selection.trend();
  }
}
