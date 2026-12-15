// Opt-in local read-only sample. Use two small cohorts; retain only aggregate metrics.
import { globSync, statSync, realpathSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { UsageStore } from '../server/usage/store.ts';
import { collect } from '../server/usage/collector.ts';
import { usageRpc } from '../shared/usage.ts';
import assert from 'node:assert/strict';

if (!process.argv.includes('--local-sample'))
  throw Error('Pass --local-sample to read recent local Codex usage records');
const dir = mkdtempSync(join(realpathSync(tmpdir()), 'wb-usage-bench-'));
const db = join(dir, 'usage.sqlite');
const store = new UsageStore(db);
const home = realpathSync(process.env.CODEX_HOME || join(homedir(), '.codex'));
function start() {
  const cpu = process.cpuUsage(),
    time = performance.now();
  return () => {
    const delta = process.cpuUsage(cpu),
      elapsedMs = performance.now() - time;
    return { elapsedMs, oneCorePct: (delta.user + delta.system) / 10 / elapsedMs, rssBytes: process.memoryUsage().rss };
  };
}
try {
  const files = [];
  for (const ext of ['.jsonl', '.jsonl.zst']) {
    const candidates = globSync(join(home, 'sessions/*/*/*/*' + ext))
      .map((path) => ({ path, stat: statSync(path) }))
      .filter(({ stat }) => stat.size < 40e6 && stat.size > 1e6)
      .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)
      .slice(1, 9);
    for (const { path } of candidates) files.push({ path, id: 'codex:' + path.slice(-36 - ext.length, -ext.length) });
  }
  assert.ok(files.length);
  store.sessions(
    files.map(({ id }, i) => ({
      id,
      project: 'p',
      workspace: 'w' + (i % 3),
      wid: 'w' + (i % 3),
      name: 'w',
      agents: ['a' + i],
      provider: 'codex',
    })),
  );
  let bytes = 0;
  const backfill = start();
  for (const { path, id } of files) bytes += await collect(store, id, path);
  console.log('backfill', {
    ...backfill(),
    files: files.length,
    bytes,
    events: store.db.prepare('SELECT count(*) as n FROM usage_events').get().n,
  });
  const idle = start();
  let repeatBytes = 0;
  for (const { path, id } of files) repeatBytes += await collect(store, id, path);
  await pause(10000);
  console.log('second pass and idle', { ...idle(), repeatBytes });
  for (const action of ['overview', 'query']) {
    const samples = [];
    for (let i = 0; i < 100; i++) {
      store.cache.clear();
      const t = performance.now();
      const r = store.query({
        projectConfig: 'p',
        action,
        from: Date.now() - (action === 'query' ? 30 : 1) * 86400000,
        to: Date.now(),
        agentId: 'a1',
        workspaceId: 'w1',
        zone: 'Asia/Shanghai',
        group: 'model',
        interval: 'day',
      });
      JSON.stringify(usageRpc.output.parse(r));
      samples.push(performance.now() - t);
      if (i === 0) console.log({ indexed: r.indexed, errors: r.errors, pending: r.pending });
    }
    console.log(action, { p95Ms: samples.sort((a, b) => a - b)[94] });
  }
} finally {
  store.db.close();
  rmSync(dir, { recursive: true, force: true });
}
