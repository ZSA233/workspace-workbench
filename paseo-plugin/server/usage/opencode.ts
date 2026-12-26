import { DatabaseSync } from 'node:sqlite';
import { lstat } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { vendor } from './collector.ts';
import type { Event, UsageStore } from './store.ts';

export async function openCodeSessions(path: string) {
  if (!(await lstat(path).catch(() => null))?.isFile()) return [];
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db
      .prepare('SELECT id FROM session WHERE EXISTS (SELECT 1 FROM message WHERE session_id=session.id)')
      .all()
      .map((r) => 'opencode:' + String(r.id));
  } finally {
    db.close();
  }
}

type Position = [created: number, id: string];
type Cursor = { identity: string; time: number; last: string; partial: boolean; pending?: Position[] };
const batchSize = 128;

// Extract only accounting fields and role. A malformed JSON document is a
// gap until its role and timestamp can be verified. It cannot block a page.
const fields = `m.id, m.time_created, CASE WHEN json_valid(m.data) THEN json_extract(m.data,
  '$.role', '$.modelID', '$.time.completed', '$.tokens.input', '$.tokens.output',
  '$.tokens.cache.read', '$.tokens.cache.write', '$.tokens.reasoning', '$.tokens.total') END accounting`;
const integer = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function validPositions(pending: Position[]) {
  return (
    Array.isArray(pending) &&
    pending.length <= batchSize &&
    pending.every((p) => Array.isArray(p) && p.length === 2 && integer(p[0]) && typeof p[1] === 'string') &&
    new Set(pending.map((p) => JSON.stringify(p))).size === pending.length
  );
}

function accounting(value: unknown) {
  if (typeof value !== 'string') return;
  const [role, model, at, input, output, cached, written, reason, total]: unknown[] = JSON.parse(value);
  return { role, model, at, input, output, cached, written, reason, total };
}
// Completion and token fields can arrive in separate database updates.
// Resolve an unfinished position only when both identity and totals agree.
function recordUsage(value: unknown, events: Event[]) {
  const row = accounting(value);
  if (!row || typeof row.role !== 'string' || !row.role) return 'waiting';
  if (row.role !== 'assistant') return 'ignored';
  if (!row.at) return 'waiting';
  const { input, output, reason, cached, written, total, at } = row;
  if (
    !integer(input) ||
    !integer(output) ||
    !integer(reason) ||
    !integer(cached) ||
    !integer(written) ||
    !integer(at)
  ) {
    return 'waiting';
  }
  const allInput = input + cached + written;
  const allOutput = total === allInput + output ? output : output + reason;
  if (!Number.isSafeInteger(allInput + allOutput) || (total != null && allInput + allOutput !== total)) {
    return 'waiting';
  }
  if (allInput + allOutput === 0) return 'completed';
  const model = typeof row.model === 'string' && row.model ? row.model.slice(0, 256) : '未记录模型';
  events.push({
    model,
    vendor: vendor(model),
    at,
    input: allInput,
    output: allOutput,
    read: cached,
    write: written,
    reason,
  });
  return 'completed';
}

async function sourceIdentity(path: string) {
  const file = await lstat(path);
  if (!file.isFile()) throw Error('usage_untrusted_path');
  return file.dev + ':' + file.ino;
}

// A gap is bound to the original database, session, time and message ID.
// Check only those keys, not the whole tail after the oldest unfinished row.
function revisit(db: DatabaseSync, sid: string, cursor: Cursor, events: Event[]) {
  if (!cursor.pending?.length) return { completed: 0, advanced: false };
  let completed = 0;
  const resolved = new Set<number>();
  const rows = db.prepare(`SELECT g.key position,${fields}
    FROM json_each(?) g CROSS JOIN message m
    WHERE m.session_id=? AND m.time_created=json_extract(g.value,'$[0]') AND m.id=json_extract(g.value,'$[1]')`);
  for (const row of rows.iterate(JSON.stringify(cursor.pending), sid)) {
    const result = recordUsage(row.accounting, events);
    if (result === 'waiting') continue;
    if (result === 'completed') completed++;
    resolved.add(Number(row.position));
  }
  cursor.pending = cursor.pending.filter((_, i) => !resolved.has(i));
  return { completed, advanced: resolved.size > 0 };
}

export async function collectOpenCode(store: UsageStore, id: string, path: string) {
  const identity = await sourceIdentity(path);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const sid = id.slice('opencode:'.length);
    const checkpoint = store.checkpoint(id);
    const previous: Cursor | undefined = checkpoint.value;
    const snapshot = checkpoint.raw;
    const replace =
      previous?.identity !== identity ||
      !integer(previous.time) ||
      typeof previous.last !== 'string' ||
      (previous.pending !== undefined && !validPositions(previous.pending));
    const cursor: Cursor = replace ? { identity, time: 0, last: '', partial: false } : previous;
    const query = db.prepare(`SELECT ${fields} FROM message m
      WHERE m.session_id=? AND (m.time_created,m.id)>(?,?) AND
        CASE WHEN json_valid(m.data) THEN
          CASE WHEN json_type(m.data,'$.role')='text' THEN json_extract(m.data,'$.role') IN ('assistant','') ELSE 1 END
        ELSE 1 END
      ORDER BY m.time_created,m.id LIMIT ${batchSize}`);
    const events: Event[] = [];
    let { completed: n, advanced } = revisit(db, sid, cursor, events);
    const pending = cursor.pending ?? [];
    while (true) {
      const batch = query.all(sid, cursor.time, cursor.last);
      let full = false;
      for (const row of batch) {
        if (!integer(row.time_created) || typeof row.id !== 'string') throw Error('usage_position_invalid');
        const result = recordUsage(row.accounting, events);
        if (result === 'waiting') {
          // Keep the checkpoint bounded. Never advance past an unrecorded gap.
          if (pending.length >= batchSize) {
            full = true;
            break;
          }
          pending.push([row.time_created, row.id]);
        } else if (result === 'completed') n++;
        cursor.time = row.time_created;
        cursor.last = row.id;
        advanced = true;
      }
      if (events.length) store.stage(id, events.splice(0));
      if (full || batch.length < batchSize) break;
      await pause(15);
    }
    if (identity !== (await sourceIdentity(path))) throw Error('usage_file_changed');
    if (pending.length) cursor.pending = pending;
    else delete cursor.pending;
    const partial = cursor.partial || pending.length > 0;
    // Persist a new session's pending positions even before its first completion.
    // A replacement without verified completions must preserve existing history.
    if (n || (advanced && (!replace || !snapshot))) store.commit(id, cursor, replace, partial, snapshot);
    else if (!replace) store.recovered(id, partial);
    else store.status(id, 'error', 'missing');
    return n;
  } finally {
    db.close();
    store.discard(id);
  }
}
