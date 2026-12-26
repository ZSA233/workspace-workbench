import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { Dimension, Totals, UsageInput, UsageRow } from '../../shared/usage.ts';
import { day, hour, metrics, sums } from './rollups.ts';

export const empty = (): Totals => ({ input: 0, output: 0, read: null, write: null, reason: null });
export const add = (a: Totals, b: Totals) => {
  for (const k of metrics) if (b[k] != null) a[k] = (a[k] ?? 0) + b[k]!;
};

export function scopeWhere(q: UsageInput) {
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

// List totals, time series and their boundary reads must apply identical filters.
// Keep the session join first so SQLite seeks (sid,at) even for host-wide requests.
const sessions = 'usage_sessions s JOIN usage_refs r ON r.sid=s.id';
type Range = [from: number, to: number];

export class UsageSelection {
  private db: DatabaseSync;
  private q: UsageInput;
  private where: string;
  private params: SQLInputValue[];
  private key: string;
  private label: string;

  constructor(db: DatabaseSync, q: UsageInput, enabled: string) {
    this.db = db;
    this.q = q;
    const host = q.action !== 'overview' && q.scope === 'host';
    const group = q.group || (host ? 'project' : 'workspace');
    const fields: Record<Dimension, string> = {
      project: 'projectKey',
      workspace: host ? "projectKey || '/' || workspace" : 'workspace',
      session: host ? 'sessionKey' : 'e.sid',
      provider: 'provider',
      model: 'model',
      vendor: 'vendor',
    };
    const names = {
      ...fields,
      project: 'projectName',
      session: 'substr(e.sid,-8)',
      workspace: host ? "CASE WHEN s.project='' THEN '未归属' ELSE projectName||' · '||name END" : 'name',
    };
    this.key = fields[group];
    this.label = names[group];
    const { params, where } = scopeWhere(q);
    this.where = where + enabled;
    this.params = params;
    for (const d of Object.keys(fields) as Dimension[]) {
      const value = q.filters?.[d];
      if (value) {
        this.where += ' AND ' + fields[d] + '=?';
        this.params.push(value);
      }
    }
  }

  // Full UTC days/hours come from rollups. Partial hours always read events
  // with the exact half-open bounds, including sub-minute intervals.
  rows(trend = false) {
    const parts: string[] = [];
    const args: SQLInputValue[] = [];
    const part = (table: 'events' | 'hourly' | 'daily', start: number, end: number) => {
      if (start >= end) return;
      parts.push(
        `SELECT ${trend ? 'at' : this.key} k,${trend ? "''" : this.label} label,${sums}
         FROM ${sessions} CROSS JOIN usage_${table} e ON e.sid=s.id
         WHERE ${this.where} AND at>=? AND at<? GROUP BY k`,
      );
      args.push(...this.params, start, end);
    };
    const { from, to } = this.q;
    const a = Math.min(to, Math.ceil(from / hour) * hour);
    const b = Math.max(a, Math.floor(to / hour) * hour);
    part('events', from, a);
    if (trend) part('hourly', a, b);
    else {
      const start = Math.min(b, Math.ceil(a / day) * day);
      const end = Math.max(start, Math.floor(b / day) * day);
      part('hourly', a, start);
      part('daily', start, end);
      part('hourly', end, b);
    }
    part('events', b, to);
    return this.db
      .prepare('SELECT k AS key,label,' + sums + ' FROM (' + parts.join(' UNION ALL ') + ') GROUP BY k')
      .all(...args) as unknown as UsageRow[];
  }

  private boundaryRows(ranges: Range[]) {
    // Only UTC hours straddling two local labels reach here. Coalesce adjacent
    // ranges and bind once instead of querying twice per hour. All supported
    // dates start in 1970 and local bucket boundaries fall on whole minutes.
    return this.db
      .prepare(
        `WITH bounds AS MATERIALIZED (
         SELECT json_extract(value,'$[0]') lo,json_extract(value,'$[1]') hi FROM json_each(?)
       )
       SELECT min(at) AS key,${sums} FROM bounds CROSS JOIN ${sessions}
       CROSS JOIN usage_events e ON e.sid=s.id
       WHERE ${this.where} AND at>=lo AND at<hi GROUP BY at/60000`,
      )
      .all(JSON.stringify(ranges), ...this.params) as unknown as UsageRow[];
  }

  trend() {
    const q = this.q;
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
    const labelAt = (at: number) => {
      const date = fmt.format(at);
      if (q.interval === 'month') return date.slice(0, 7);
      if (q.interval === 'hour') return date.slice(0, 13) + ':00 ' + date.slice(17);
      return date.slice(0, 10);
    };
    const buckets = new Map<string, UsageRow>();
    const merge = (row: UsageRow, label: string) => {
      let bucket = buckets.get(label);
      if (!bucket) {
        bucket = { key: String(row.key), label, ...empty() };
        buckets.set(label, bucket);
      } else if (Number(row.key) < Number(bucket.key)) bucket.key = String(row.key);
      add(bucket, row);
    };
    const split: Range[] = [];
    for (const row of this.rows(true)) {
      const at = Number(row.key);
      const label = labelAt(at);
      if (at % hour === 0 && at + hour <= q.to && label !== labelAt(at + hour - 1)) {
        const last = split.at(-1);
        if (last && last[1] === at) last[1] += hour;
        else split.push([at, at + hour]);
      } else merge(row, label);
    }
    if (split.length) {
      for (const row of this.boundaryRows(split)) merge(row, labelAt(Number(row.key)));
    }
    return Array.from(buckets.values()).sort((a, b) => Number(a.key) - Number(b.key));
  }
}
