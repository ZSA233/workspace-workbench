import { open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import * as zlib from 'node:zlib';
import { setTimeout as pause } from 'node:timers/promises';
import type { Quota, Totals } from '../../shared/usage.ts';
import type { Event, UsageStore } from './store.ts';
import { digest, historical } from './quota.ts';
type Cursor = {
  file: string;
  size: number;
  mtime: number;
  offset: number;
  boundary: string;
  model: string;
  last?: Totals;
  account?: string;
  own?: boolean;
  fork?: number;
  samples?: Record<string, { at: number; value: string }>;
  partial?: boolean;
};
const fields = ['input', 'output', 'read', 'write', 'reason'] as const;
function tokens(t: any): Totals | undefined {
  if (!t) return;
  const v = {
    input: t.input_tokens,
    output: t.output_tokens,
    read: t.cached_input_tokens ?? null,
    write: t.cache_write_input_tokens ?? null,
    reason: t.reasoning_output_tokens ?? null,
  };
  if (
    fields.every((k) => (k !== 'input' && k !== 'output' && v[k] == null) || (Number.isSafeInteger(v[k]) && v[k] >= 0))
  )
    return v;
}
export function vendor(model: string) {
  for (const [pattern, label] of [
    [/^(openai\/|gpt-|o[134](-|$)|codex)/i, 'OpenAI'],
    [/^(anthropic\/|claude-)/i, 'Anthropic'],
    [/^(google\/|gemini-)/i, 'Google'],
    [/^(zhipuai\/|glm-)/i, '智谱'],
    [/^deepseek/i, 'DeepSeek'],
    [/^qwen/i, '阿里云'],
    [/^kimi/i, 'Moonshot'],
  ] as const)
    if (pattern.test(model)) return label;
  return '未识别厂商';
}
export function codex(record: any, s: Cursor, id: string, quotas: Quota[], snapshots: Quota[]): Event | undefined {
  const p = record.payload,
    at = Date.parse(record.timestamp);
  if (!p) return;
  if (record.type === 'session_meta') {
    s.own = p.id === id;
    if (s.own) {
      s.account =
        p.account_scoped === true && typeof p.creator_account_id === 'string'
          ? digest('codex:' + p.creator_account_id)
          : undefined;
      if (p.forked_from_id) s.fork = Date.parse(p.timestamp) || at;
    }
    return;
  }
  if (record.type === 'turn_context') {
    s.model = typeof p.model === 'string' ? p.model.slice(0, 256) : '';
    return;
  }
  if (record.type !== 'event_msg' || p.type !== 'token_count' || !Number.isFinite(at)) return;
  const prev = s.last,
    now = tokens(p.info?.total_token_usage),
    last = tokens(p.info?.last_token_usage);
  if (now) s.last = now;
  if (!s.own || (s.fork && at < s.fork)) return;
  for (const q of historical(s.account, at, p.rate_limits, quotas)) {
    const samples = (s.samples ??= {}),
      prior = samples[q.key],
      value = JSON.stringify([q.reset, q.remaining, q.plan]);
    if (prior && prior.value === value && Math.abs(prior.at - at) < 900000) continue;
    samples[q.key] = { at, value };
    snapshots.push(q);
  }
  if (!now) {
    if (last) s.partial = true;
    return;
  }
  let v = last || now;
  if (prev) {
    const diff = { ...now };
    for (const k of fields) {
      if (now[k] != null && prev[k] != null) diff[k] = now[k]! - prev[k]!;
    }
    if (!diff.input && !diff.output) return;
    if (fields.some((k) => (diff[k] ?? 0) < 0)) {
      s.partial = true;
      if (!last) return;
    } else v = diff;
  } else if (s.fork && !last) {
    s.partial = true;
    return;
  } else if (last && last.input + last.output !== now.input + now.output) s.partial = true;
  if (!v.input && !v.output) return;
  const model = s.model || '未记录模型';
  return { at, model, vendor: vendor(model), ...v };
}
async function boundary(file: Awaited<ReturnType<typeof open>>, end: number) {
  const b = Buffer.alloc(Math.min(256, end));
  if (end) await file.read(b, 0, b.length, end - b.length);
  return createHash('sha256').update(b).digest('hex');
}
export async function collect(store: UsageStore, id: string, path: string, throttle = true) {
  if ((await realpath(path)) !== path) throw Error('usage_untrusted_path');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat(),
      key = stat.dev + ':' + stat.ino,
      compressed = path.endsWith('.zst');
    if (!stat.isFile() || !stat.size) throw Error('usage_not_ready');
    const prev: Cursor | undefined = store.state(id);
    const previous = prev ? JSON.stringify(prev) : '';
    if (prev?.file === key && prev.size === stat.size && prev.mtime === stat.mtimeMs) {
      store.recovered(id, prev.partial);
      return 0;
    }
    const append =
      !!prev &&
      !compressed &&
      prev.file === key &&
      stat.size > prev.size &&
      (await boundary(file, prev.offset)) === prev.boundary;
    const state: Cursor = append ? prev : { file: key, offset: 0, model: '', boundary: '', size: 0, mtime: 0 };
    const start = state.offset;
    const current: Quota[] = JSON.parse(store.setting('quotas') || '[]');
    const input = file.createReadStream({ autoClose: false, start, end: stat.size - 1, highWaterMark: 128 * 1024 });
    const stream = compressed ? input.pipe(zlib.createZstdDecompress()) : input;
    if (compressed) input.on('error', (err) => stream.destroy(err));
    const rows: Event[] = [],
      snapshots: Quota[] = [];
    const flush = () => {
      if (rows.length) store.stage(id, rows.splice(0));
      if (snapshots.length) {
        store.stageHistory(id, snapshots.splice(0));
      }
    };
    let pending: Buffer[] = [],
      size = 0,
      read = 0,
      skip = false;
    let began = performance.now();
    const consume = (line: Buffer) => {
      if (!/"type"\s*:\s*"(session_meta|turn_context|event_msg)"/.test(line.toString('utf8', 0, 140))) return;
      if (line.subarray(0, 140).includes('"event_msg"') && !line.subarray(0, 256).includes('"token_count"')) return;
      try {
        const row = codex(JSON.parse(line.toString()), state, id.slice('codex:'.length), current, snapshots);
        if (row) rows.push(row);
      } catch {
        state.partial = true;
      }
    };
    for await (const block of stream) {
      const buf = block as Buffer;
      let i = 0;
      while (i < buf.length) {
        const end = buf.indexOf(10, i),
          segment = buf.subarray(i, end === -1 ? buf.length : end);
        size += segment.length;
        // Drop large response bodies before buffering or decoding their contents.
        if (
          size === segment.length &&
          !skip &&
          segment.length > 160 &&
          !segment.subarray(0, 140).includes('"session_meta"') &&
          !segment.subarray(0, 140).includes('"turn_context"') &&
          !segment.subarray(0, 140).includes('"event_msg"')
        )
          skip = true;
        if (size > 16 * 1024 * 1024) {
          skip = true;
          pending = [];
        }
        if (end === -1) {
          if (!skip) pending.push(segment);
          break;
        }
        if (!skip) consume(pending.length ? Buffer.concat([...pending, segment]) : segment);
        state.offset += size + 1;
        skip = false;
        size = 0;
        pending = [];
        i = end + 1;
      }
      read += buf.length;
      if (rows.length >= 256 || snapshots.length >= 256) flush();
      if (throttle && performance.now() - began >= 1.5) {
        await pause(Math.min(160, Math.ceil((performance.now() - began) * 28)));
        began = performance.now();
      }
    }
    if (compressed && size && !skip) consume(Buffer.concat(pending));
    if (!state.own) throw Error('usage_identity_mismatch');
    flush();
    const end = await file.stat();
    if (end.size < stat.size || (end.size === stat.size && end.mtimeMs !== stat.mtimeMs))
      throw Error('usage_file_changed');
    state.size = stat.size;
    state.mtime = stat.mtimeMs;
    state.boundary = compressed ? '' : await boundary(file, state.offset);
    store.commit(id, state, !append, !!state.partial, previous);
    return read;
  } finally {
    store.discard(id);
    await file.close();
  }
}
