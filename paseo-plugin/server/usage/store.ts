import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { digest } from './quota.ts';
import { basename, dirname } from 'node:path';
import {
  count,
  type Dimension,
  type Quota,
  type Totals,
  type UsageInput,
  type UsageResult,
  type UsageRow,
} from '../../shared/usage.ts';

export const hour = 3600000,
  day = 24 * hour;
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
export const empty = (): Totals => ({ input: 0, output: 0, read: null, write: null, reason: null });
const metrics = ['input', 'output', 'read', 'write', 'reason'] as const;
const sums = metrics.map((m) => 'sum(' + m + ') ' + m).join(',');

const add = (a: Totals, b: Totals) => {
  for (const k of metrics) if (b[k] != null) a[k] = (a[k] ?? 0) + b[k]!;
};
const schema =
  'sid TEXT,at INTEGER,model TEXT,vendor TEXT,input INTEGER,output INTEGER,read INTEGER,write INTEGER,reason INTEGER';
const increment = metrics
  .map(
    (m) => m + '=CASE WHEN ' + m + ' IS NULL THEN excluded.' + m + ' ELSE ' + m + '+coalesce(excluded.' + m + ',0) END',
  )
  .join(',');
function projectLabel(project: string) {
  if (!project) return '未归属';
  const dir = dirname(project);
  return basename(dir) === '.workspace-workbench' ? basename(dirname(dir)) : dir === '.' ? project : basename(dir);
}
function scopeWhere(q: UsageInput) {
  const scope = q.action === 'overview' ? 'project' : q.scope || 'project';
  const params: SQLInputValue[] = [];
  let where = '1';
  if (scope !== 'host') {
    where = 's.project=?';
    params.push(q.projectConfig);
  }
  if (scope === 'workspace') {
    where += " AND s.wid=? AND s.wid<>''";
    params.push(q.workspaceId || '');
  }
  if (scope === 'session') {
    where += ' AND s.id IN (SELECT sid FROM aliases WHERE agent=?)';
    params.push(q.agentId || '');
  }
  return { where, params };
}
export class UsageStore {
  db: DatabaseSync;
  cache = new Map<string, UsageResult>();
  // Session titles are presentation-only and can contain user text. Never persist them.
  private titles = new Map<string, string>();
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
  sessions(rows: Session[]) {
    const put = this.db.prepare(`INSERT INTO usage_sessions VALUES(?,?,?,?,?,?)
 ON CONFLICT(id) DO UPDATE SET workspace=excluded.workspace,wid=excluded.wid,name=excluded.name,project=excluded.project
 WHERE (project=excluded.project OR project='') AND (project<>excluded.project OR workspace<>excluded.workspace OR wid<>excluded.wid OR name<>excluded.name)`);
    const refs = this.db
      .prepare(`INSERT INTO usage_refs VALUES(?,?,?,?) ON CONFLICT(sid) DO UPDATE SET projectKey=excluded.projectKey,projectName=excluded.projectName
       WHERE (projectKey<>excluded.projectKey OR projectName<>excluded.projectName) AND EXISTS(SELECT 1 FROM usage_sessions WHERE id=? AND project=?)`);
    const alias = this.db.prepare('INSERT OR IGNORE INTO aliases VALUES(?,?)');
    const removePending = this.db.prepare('DELETE FROM usage_sessions WHERE id=?');
    const removeAlias = this.db.prepare('DELETE FROM aliases WHERE agent=? AND sid=?');
    const removeStatus = this.db.prepare('DELETE FROM usage_sync_state WHERE sid=?');
    const status = this.db.prepare("INSERT OR IGNORE INTO usage_sync_state VALUES(?,'pending',0)");
    this.transaction(() => {
      for (const s of rows) {
        put.run(s.id, s.project, s.workspace, s.wid, s.name, s.provider);
        refs.run(s.id, digest(s.project), s.projectName || projectLabel(s.project), digest(s.id), s.id, s.project);
        if (!s.project) {
          status.run(s.id);
          continue;
        }
        if (s.title) this.titles.set(s.id, s.title.slice(0, 100));
        else this.titles.delete(s.id);
        for (const id of s.agents) {
          const pending = s.provider + ':pending:' + id;
          if (pending !== s.id) {
            removePending.run(pending);
            removeAlias.run(id, pending);
            removeStatus.run(pending);
          }
          alias.run(id, s.id);
        }
        status.run(s.id);
      }
    });
  }
  markLegacyCodex(format: number) {
    const changes = this.db
      .prepare(
        `UPDATE usage_sync_state SET status='updating'
       WHERE status IN ('ready','partial') AND sid IN (SELECT sid FROM usage_sources
       WHERE sid LIKE 'codex:%' AND coalesce(json_extract(state,'$.format'),0)<>?)`,
      )
      .run(format);
    if (changes.changes) this.cache.clear();
  }
  recovered(id: string, partial = false) {
    if (this.db.prepare("SELECT 1 FROM usage_sync_state WHERE sid=? AND status='error'").get(id))
      this.status(id, partial ? 'partial' : 'ready');
  }
  status(id: string, status: string) {
    this.db.prepare('INSERT OR REPLACE INTO usage_sync_state VALUES(?,?,?)').run(id, status, Date.now());
    this.cache.clear();
  }
  state(id: string) {
    const s = this.db.prepare('SELECT state FROM usage_sources WHERE sid=?').get(id);
    return s ? JSON.parse(String(s.state)) : undefined;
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
    });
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
  commit(
    id: string,
    state: unknown,
    replace: boolean,
    partial = false,
    previous?: string,
    correction?: { event: Event; at: number },
  ) {
    this.transaction(() => {
      // A retiring plugin generation must never replay the same delta.
      if (
        previous !== undefined &&
        (this.db.prepare('SELECT state FROM usage_sources WHERE sid=?').get(id)?.state ?? '') !== previous
      )
        throw Error('usage_snapshot_superseded');
      if (replace)
        for (const tab of ['usage_events', 'usage_hourly', 'usage_daily', 'usage_responses'])
          this.db.prepare('DELETE FROM ' + tab + ' WHERE sid=?').run(id);
      if (correction) {
        const { event, at } = correction;
        const updated = this.db
          .prepare(
            `UPDATE usage_events SET at=? WHERE rowid=(
          SELECT rowid FROM usage_events WHERE sid=? AND at=? AND model=? AND ${metrics.map((m) => m + ' IS ?').join(' AND ')}
          ORDER BY rowid DESC LIMIT 1)`,
          )
          .run(at, id, event.at, event.model, ...metrics.map((m) => event[m]));
        if (!updated.changes) throw Error('usage_response_missing');
      }
      this.db.prepare('INSERT INTO usage_responses SELECT * FROM response_stage WHERE sid=?').run(id);
      this.db.prepare('INSERT INTO usage_events SELECT * FROM staged WHERE sid=?').run(id);
      for (const [tab, ms] of [
        ['usage_hourly', hour],
        ['usage_daily', day],
      ] as const) {
        if (correction) {
          const { event, at } = correction;
          const before = Math.floor(event.at / ms) * ms,
            after = Math.floor(at / ms) * ms;
          if (before !== after)
            for (const bucket of [before, after]) {
              this.db.prepare(`DELETE FROM ${tab} WHERE sid=? AND at=? AND model=?`).run(id, bucket, event.model);
              this.db
                .prepare(
                  `INSERT INTO ${tab} SELECT sid,?,model,vendor,${sums} FROM usage_events
              WHERE sid=? AND at>=? AND at<? AND model=? GROUP BY sid,model`,
                )
                .run(bucket, id, bucket, bucket + ms, event.model);
            }
        }
        this.db
          .prepare(
            `INSERT INTO ${tab} SELECT sid,at/${ms}*${ms} bucket,model,vendor,${sums} FROM staged WHERE sid=? GROUP BY sid,bucket,model ON CONFLICT(sid,at,model) DO UPDATE SET ${increment}`,
          )
          .run(id);
      }
      if (this.setting('quotaStatus') === 'ready')
        this.db
          .prepare('INSERT OR IGNORE INTO quota_snapshots SELECT k,at,snapshot FROM quota_stage WHERE sid=?')
          .run(id);
      this.discard(id);
      this.db.prepare('INSERT OR REPLACE INTO usage_sources VALUES(?,?)').run(id, JSON.stringify(state));
      this.status(id, partial ? 'partial' : 'ready');
    });
  }
  setting(key: string) {
    return String(this.db.prepare('SELECT v FROM settings WHERE k=?').get(key)?.v ?? '');
  }
  set(key: string, value: string) {
    this.db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(key, value);
    this.cache.clear();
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
    const cacheKey = JSON.stringify(q),
      hit = this.cache.get(cacheKey);
    if (hit) return hit;
    const providers = this.setting('providers');
    const enabled = providers
      ? " AND provider IN (SELECT value FROM json_each((SELECT v FROM settings WHERE k='providers')))"
      : '';
    const scope = scopeWhere(q);
    const health = this.db
      .prepare(
        `SELECT sum(status in ('pending','updating')) pending,sum(status in ('partial','error')) errors,sum(status in ('partial','ready','updating')) loaded,max(updated) updated FROM usage_sessions s JOIN usage_sync_state u ON u.sid=s.id WHERE ${scope.where}${enabled}`,
      )
      .get(...scope.params)!;
    const unsupported = this.db
      .prepare(
        'SELECT DISTINCT provider FROM usage_sessions s JOIN usage_sync_state u ON u.sid=s.id WHERE ' +
          scope.where +
          " AND status='unsupported'" +
          enabled,
      )
      .all(...scope.params)
      .map((r) => String(r.provider));
    const result: UsageResult = {
      total: empty(),
      rows: [],
      trend: [],
      more: false,
      session: null,
      workspace: null,
      quotas: JSON.parse(this.setting('quotas') || '[]'),
      history: [],
      updated: Number(health.updated),
      errors: Number(health.errors) + Number(this.setting('syncError')),
      pending: Number(health.pending),
      indexed: Number(health.loaded),
      unsupported,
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
        const total = this.select({ ...q, filters: { workspace: result.workspaceKey } }, false);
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
    } else this.aggregate(q, result);
    if (result.trend.length > 2048) return result;
    if (this.cache.size >= 48) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(cacheKey, result);
    return result;
  }
  // UTC aggregates cover whole buckets. Only partial boundary hours need event rows.
  private select(q: UsageInput, trend: boolean) {
    const host = q.action !== 'overview' && q.scope === 'host';
    const group = q.group || (host ? 'project' : 'workspace'),
      fields: Record<Dimension, string> = {
        project: 'projectKey',
        workspace: host ? "projectKey || '/' || workspace" : 'workspace',
        session: host ? 'sessionKey' : 'e.sid',
        provider: 'provider',
        model: 'model',
        vendor: 'vendor',
      };
    const names: Record<Dimension, string> = {
      ...fields,
      project: 'projectName',
      session: 'substr(e.sid,-8)',
      workspace: host ? "CASE WHEN s.project='' THEN '未归属' ELSE projectName||' · '||name END" : 'name',
    };
    let { params, where } = scopeWhere(q);
    if (this.setting('providers'))
      where += " AND provider IN (SELECT value FROM json_each((SELECT v FROM settings WHERE k='providers')))";
    for (const d of Object.keys(fields) as Dimension[]) {
      const v = q.filters?.[d];
      if (v) {
        where += ' AND ' + fields[d] + '=?';
        params.push(v);
      }
    }
    const parts: string[] = [];
    function part(table: string, a: number, b: number) {
      if (a >= b) return;
      parts.push(
        `SELECT ${trend ? 'at' : fields[group]} k,${trend ? "''" : names[group]} label,${sums} FROM usage_sessions s JOIN usage_refs r ON r.sid=s.id JOIN usage_${table} e ON e.sid=s.id WHERE ${where} AND at>=? AND at<? GROUP BY k`,
      );
      args.push(...params, a, b);
    }
    const args: SQLInputValue[] = [];
    const a = Math.min(q.to, Math.ceil(q.from / hour) * hour),
      b = Math.max(a, Math.floor(q.to / hour) * hour);
    part('events', q.from, a);
    const start = Math.min(b, Math.ceil(a / day) * day),
      end = Math.max(start, Math.floor(b / day) * day);
    if (trend) part('hourly', a, b);
    else {
      part('hourly', a, start);
      part('daily', start, end);
      part('hourly', end, b);
    }
    part('events', b, q.to);
    return this.db
      .prepare('SELECT k AS key,label,' + sums + ' FROM (' + parts.join(' UNION ALL ') + ') GROUP BY k')
      .all(...args) as unknown as UsageRow[];
  }
  private aggregate(q: UsageInput, out: UsageResult) {
    const rows = this.select(q, false).sort((a, b) => count(b) - count(a) || a.key.localeCompare(b.key));
    for (const r of rows) {
      add(out.total, r);
      if (q.scope !== 'host' && q.group === 'session' && this.titles.has(r.key))
        r.label = this.titles.get(r.key) + ' · ' + r.label;
    }
    const offset = q.offset || 0;
    const page = q.action === 'models' ? 200 : 30;
    out.rows = rows.slice(offset, offset + page);
    out.more = offset + page < rows.length;
    if (q.action === 'models') return;
    const fmt = new Intl.DateTimeFormat('sv-SE', {
      timeZone: q.zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'longOffset',
    });
    const buckets = new Map<string, UsageRow>();
    const merge = (at: number, r: Totals) => {
      const date = fmt.format(at),
        label =
          q.interval === 'month'
            ? date.slice(0, 7)
            : q.interval === 'hour'
              ? date.slice(0, 13) + ':00 ' + date.slice(17)
              : date.slice(0, 10);
      let v = buckets.get(label);
      if (!v) {
        v = { key: String(at), label, ...empty() };
        buckets.set(label, v);
      }
      add(v, r);
    };
    for (const row of this.select(q, true)) {
      const at = Number(row.key);
      // A non-integral UTC offset can split a UTC hour between two local buckets.
      const minute = Number(fmt.format(at).slice(14, 16));
      if (
        at % hour === 0 &&
        minute &&
        at + hour <= q.to &&
        (q.interval === 'hour' || fmt.format(at).slice(0, 10) !== fmt.format(at + hour - 1).slice(0, 10))
      ) {
        const cut = at + (60 - minute) * 60000;
        for (const x of [
          this.select({ ...q, from: at, to: cut }, true),
          this.select({ ...q, from: cut, to: at + hour }, true),
        ])
          for (const part of x) merge(Number(part.key), part);
      } else merge(at, row);
    }
    out.trend = Array.from(buckets.values()).sort((a, b) => Number(a.key) - Number(b.key));
  }
}
