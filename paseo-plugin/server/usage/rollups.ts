import type { DatabaseSync } from 'node:sqlite';
import type { Event } from './store.ts';

export const hour = 3_600_000;
export const day = 24 * hour;
export const metrics = ['input', 'output', 'read', 'write', 'reason'] as const;
export const sums = metrics.map((m) => `sum(${m}) ${m}`).join(',');
const buckets = [
  ['usage_hourly', hour],
  ['usage_daily', day],
] as const;
const increment = metrics
  .map((m) => `${m}=CASE WHEN ${m} IS NULL THEN excluded.${m} ELSE ${m}+coalesce(excluded.${m},0) END`)
  .join(',');

export type Correction = { event: Event; at: number };

// Move the previously committed response before inserting this batch. Otherwise
// a bucket rebuild already includes staged rows that the next upsert adds again.
function moveResponse(db: DatabaseSync, id: string, { event, at }: Correction) {
  const updated = db
    .prepare(
      `UPDATE usage_events SET at=? WHERE rowid=(
        SELECT rowid FROM usage_events WHERE sid=? AND at=? AND model=? AND ${metrics.map((m) => m + ' IS ?').join(' AND ')}
        ORDER BY rowid DESC LIMIT 1)`,
    )
    .run(at, id, event.at, event.model, ...metrics.map((m) => event[m]));
  if (!updated.changes) throw Error('usage_response_missing');
  for (const [table, ms] of buckets) {
    const before = Math.floor(event.at / ms) * ms,
      after = Math.floor(at / ms) * ms;
    if (before === after) continue;
    const remove = db.prepare(`DELETE FROM ${table} WHERE sid=? AND at=? AND model=?`);
    const rebuild = db.prepare(
      `INSERT INTO ${table} SELECT sid,?,model,vendor,${sums} FROM usage_events
       WHERE sid=? AND at>=? AND at<? AND model=? GROUP BY sid,model`,
    );
    for (const bucket of [before, after]) {
      remove.run(id, bucket, event.model);
      rebuild.run(bucket, id, bucket, bucket + ms, event.model);
    }
  }
}

// Called inside the same transaction as the cursor and response identities.
export function appendUsage(db: DatabaseSync, id: string, correction?: Correction) {
  if (correction) moveResponse(db, id, correction);
  db.prepare('INSERT INTO usage_events SELECT * FROM staged WHERE sid=?').run(id);
  for (const [table, ms] of buckets) {
    db.prepare(
      `INSERT INTO ${table} SELECT sid,at/${ms}*${ms} bucket,model,vendor,${sums}
       FROM staged WHERE sid=? GROUP BY sid,bucket,model
       ON CONFLICT(sid,at,model) DO UPDATE SET ${increment}`,
    ).run(id);
  }
}

// Old Codex cursors may already have crossed an hour/day boundary. The event
// ledger is authoritative even when the source file has since been archived.
// Only replace divergent totals, never reset checkpoints or unknown history.
export function repairUsageBatch(db: DatabaseSync, after: string) {
  const sessions = db
    .prepare("SELECT sid FROM usage_sources WHERE sid GLOB 'codex:*' AND sid>? ORDER BY sid LIMIT 16")
    .all(after);
  if (!sessions.length) return 'done';
  const replace = metrics.map((m) => `${m}=excluded.${m}`).join(',');
  const differs = metrics.map((m) => `${m} IS NOT excluded.${m}`).join(' OR ');
  for (const [table, ms] of buckets) {
    const repair = db.prepare(
      `INSERT INTO ${table} SELECT sid,at/${ms}*${ms} bucket,model,vendor,${sums}
       FROM usage_events WHERE sid=? GROUP BY sid,bucket,model
       ON CONFLICT(sid,at,model) DO UPDATE SET ${replace} WHERE ${differs}`,
    );
    for (const { sid } of sessions) repair.run(sid);
  }
  return String(sessions.at(-1)!.sid);
}
