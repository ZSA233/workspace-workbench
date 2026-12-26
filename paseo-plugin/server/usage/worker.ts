import { join } from 'node:path';
import { homedir } from 'node:os';
import { collectOpenCode, openCodeSessions } from './opencode.ts';
import { parentPort, workerData } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { localPaseoEndpoint } from '../paseo-endpoint.mjs';
import { UsageStore } from './store.ts';
import { readFailure } from './health.ts';
import { UsageQueue } from './queue.ts';
import { agentCensus, attribute, catalog, locate, type Agent, type Log } from './catalog.ts';
import { collect, codexFormat } from './collector.ts';
import { refreshQuotas } from './quota.ts';
import type { UsageInput } from '../../shared/usage.ts';
import { DaemonClient } from '@getpaseo/usage-client/internal/daemon-client';
import { nativeWebSocketFactory } from '@getpaseo/usage-client/internal/daemon-client-websocket-transport';
import { createPaseoApi } from '@getpaseo/usage-client';

const port = parentPort!,
  store = new UsageStore(workerData.path);
let stopped = false,
  busy = false,
  again = false,
  full = false,
  draining = false;
const dirty = new Set<string>(),
  active = new Set<string>(),
  queue = new UsageQueue();
let paths = new Map<string, Log>();
const byAgent = new Map<string, string>();
let timer: ReturnType<typeof setTimeout> | undefined;
function schedule(all: boolean, delay: number) {
  full ||= all;
  if (stopped) return;
  if (busy) {
    again = true;
    return;
  }
  if (!timer)
    timer = setTimeout(() => {
      timer = undefined;
      void sync();
    }, delay);
}
async function drain() {
  if (draining) return;
  draining = true;
  try {
    while (queue.size && !stopped) {
      const [id, log] = queue.take()!;
      try {
        if (id.startsWith('opencode:')) await collectOpenCode(store, id, log.path);
        else await collect(store, id, log.path);
      } catch (error) {
        // A newer generation already owns this delta. Do not replace its
        // successful status with the retiring reader's conflict.
        if (!(error instanceof Error && error.message === 'usage_snapshot_superseded'))
          store.status(id, 'error', readFailure(error));
      }
      await pause(20);
    }
  } finally {
    draining = false;
  }
}
async function sync() {
  busy = true;
  const all = full;
  full = false;
  const targets = new Set([...dirty, ...active]);
  dirty.clear();
  let client: DaemonClient | undefined;
  try {
    if (!all) {
      for (const agent of targets) {
        const id = byAgent.get(agent);
        const log = id && paths.get(id);
        if (!id || !log) continue;
        queue.prioritize(id, log);
        targets.delete(agent);
      }
      void drain();
      if (!targets.size) return;
    }
    const data = await catalog();
    if (!data.projects.length) return;
    client = new DaemonClient({
      url: localPaseoEndpoint(),
      clientId: 'workbench-usage-' + randomUUID(),
      clientType: 'cli',
      reconnect: { enabled: false },
      connectTimeoutMs: 5000,
      webSocketFactory: nativeWebSocketFactory,
    });
    await client.connect();
    const api = createPaseoApi(client);
    let agents: Agent[] = [];
    let discoveryError = false;
    if (all) {
      const census = await agentCensus((cursor) =>
        api.agents.list({ filter: { includeArchived: true }, page: { limit: 100, cursor } }),
      );
      agents = census.agents;
      discoveryError = !census.complete;
    } else {
      for (const id of targets) {
        try {
          const a = (await api.agents.ref(id).refresh())?.agent;
          if (a) agents.push(a);
        } catch {
          discoveryError = true;
        }
      }
    }
    const sessions = attribute(agents, data);
    const enabled = (await api.providers.snapshot()).entries.filter((e) => e.enabled !== false).map((e) => e.provider);
    store.set('providers', JSON.stringify(enabled));

    for (const s of sessions) {
      const p = data.projects.find((p) => p.configPath === s.project);
      if (p && p.displayName !== 'Workspace') s.projectName = p.displayName;
    }
    const accepted = store.sessions(sessions);
    if (accepted.length !== sessions.length) discoveryError = true;
    const wanted = new Set<string>();
    if (all && !discoveryError) byAgent.clear();
    for (const s of accepted) {
      for (const agent of s.agents) byAgent.set(agent, s.id);
      if (!['codex', 'opencode'].includes(s.provider)) {
        store.status(s.id, 'unsupported');
        continue;
      }
      if (!enabled.includes(s.provider) || s.id.includes(':pending:')) continue;
      wanted.add(s.id);
    }
    // A full census also includes local CLI sessions outside Paseo. Only
    // the background worker discovers files, never the scope selector.
    const allCodex = all && enabled.includes('codex') && (!workerData.isolated || !!process.env.CODEX_HOME);
    const found = await locate(allCodex ? undefined : new Set([...wanted].filter((k) => k.startsWith('codex:'))));
    if (!workerData.isolated && enabled.includes('opencode')) {
      const path = join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'opencode', 'opencode.db');
      const ids = new Set([...wanted].filter((id) => id.startsWith('opencode:')));
      if (all)
        try {
          for (const id of await openCodeSessions(path)) ids.add(id);
        } catch {
          discoveryError = true;
        }
      for (const id of ids) found.set(id, { path, mtime: Date.now() });
    }
    const unassigned = [...found.keys()].filter((id) => !wanted.has(id));
    store.sessions(
      unassigned.map((id) => ({
        id,
        provider: id.split(':')[0],
        project: '',
        workspace: 'unknown',
        name: '未归属',
        wid: '',
        agents: [],
      })),
    );
    for (const id of unassigned) wanted.add(id);
    if (all) {
      store.markLegacyCodex(codexFormat);
      paths = found;
    } else for (const [id, log] of found) paths.set(id, log);
    for (const id of wanted) if (!found.has(id) && !store.hasSource(id)) store.status(id, 'error', 'missing');
    queue.discover(found, all ? store.indexedCodex(codexFormat) : undefined);
    for (const agent of targets) {
      const id = byAgent.get(agent);
      if (id && found.has(id)) queue.prioritize(id, found.get(id)!);
    }
    // An incremental lookup cannot establish that the last census was complete.
    if (all || discoveryError) store.set('syncError', discoveryError ? '1' : '');
    // Historical samples need a known account window before their first read.
    if (!workerData.isolated && all) await refreshQuotas(store, client, api);
    void drain();
  } catch {
    store.set('syncError', '1');
  } finally {
    await client?.close().catch(() => {});
    busy = false;
    if (again) {
      again = false;
      schedule(full, 700);
    }
  }
}
port.on('message', (m: { id?: number; query?: UsageInput; agent?: string; phase?: string }) => {
  if (m.phase === 'stop') {
    stopped = true;
    store.db.close();
    process.exit(0);
  }
  if (m.agent) {
    if (m.phase === 'start') active.add(m.agent);
    else active.delete(m.agent);
    dirty.add(m.agent);
    schedule(false, 900);
    return;
  }
  if (m.query) {
    try {
      if (m.query.action === 'refresh') schedule(true, 100);
      port.postMessage({ id: m.id, result: store.query(m.query) });
    } catch {
      port.postMessage({ id: m.id, error: 'usage_query_failed' });
    }
  }
});
// Keep the one-time local correction independent of daemon availability and
// yield to queries and live events between transactions.
function repairRollups() {
  if (stopped) return;
  try {
    if (!store.repairRollups()) setTimeout(repairRollups, 10);
  } catch {
    console.warn('workbench_usage_rollup_repair_deferred');
    setTimeout(repairRollups, 60_000);
  }
}
setImmediate(repairRollups);
schedule(true, 1000);
setInterval(() => {
  if (active.size) schedule(false, 100);
}, 30000);
setInterval(() => schedule(true, 100), 600000);
// Re-evaluate the persisted deadline after sleep without opening a connection on idle ticks.
if (!workerData.isolated)
  setInterval(() => {
    const next = Number(store.setting('nextQuota'));
    if (next && next <= Date.now()) schedule(true, 100);
  }, 60000);
