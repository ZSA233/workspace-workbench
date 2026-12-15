import { DatabaseSync } from 'node:sqlite';
import { stat, lstat } from 'node:fs/promises';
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

// The source index is (session_id,time_created,id). Only advance past finished
// messages. Do not retrieve prompts, responses, or provider configuration.
export async function collectOpenCode(store: UsageStore, id: string, path: string) {
  const file = await stat(path),
    identity = file.dev + ':' + file.ino;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const sid = id.slice('opencode:'.length),
      previous = store.state(id);
    const snapshot = previous ? JSON.stringify(previous) : '';
    const replace = previous?.identity !== identity;
    const cursor = replace ? { identity, time: 0, last: '', partial: false } : previous;
    const query = db.prepare(`SELECT id,time_created,json_extract(data,'$.modelID') model,
 json_extract(data,'$.time.completed') at,json_extract(data,'$.tokens') usage
 FROM message WHERE session_id=? AND (time_created,id)>(?,?) AND json_extract(data,'$.role')='assistant'
 ORDER BY time_created,id LIMIT 128`);
    let n = 0,
      waiting = false;
    while (true) {
      const batch = query.all(sid, cursor.time, cursor.last);
      const events: Event[] = [];
      for (const row of batch) {
        if (!row.at) {
          waiting = true;
          break;
        }
        cursor.time = row.time_created;
        cursor.last = row.id;
        n++;
        const t = JSON.parse(String(row.usage));
        const read = t?.cache?.read,
          write = t?.cache?.write,
          reason = t?.reasoning;
        if (![t?.input, t?.output, reason, read, write, row.at].every((v) => Number.isSafeInteger(v) && v >= 0)) {
          cursor.partial = true;
          continue;
        }
        const input = t.input + read + write;
        const output = t.total === input + t.output ? t.output : t.output + reason;
        if (t.total != null && input + output !== t.total) {
          cursor.partial = true;
          continue;
        }
        if (input + output === 0) continue;
        const model = String(row.model || '未记录模型').slice(0, 256);
        events.push({ model, vendor: vendor(model), at: Number(row.at), input, output, read, write, reason });
      }
      if (events.length) store.stage(id, events);
      if (waiting || batch.length < 128) break;
      await pause(15);
    }
    if (n) store.commit(id, cursor, replace, cursor.partial || waiting, snapshot);
    else if (!previous && !waiting) store.status(id, 'error');
    return n;
  } finally {
    db.close();
    store.discard(id);
  }
}
