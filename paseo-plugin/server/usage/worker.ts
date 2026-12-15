import { join } from 'node:path';
import { homedir } from 'node:os';
import { collectOpenCode, openCodeSessions } from './opencode.ts';
import { parentPort, workerData } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { localPaseoEndpoint } from '../paseo-endpoint.mjs';
import { UsageStore } from './store.ts';
import { attribute, catalog, locate, type Agent, type Log } from './catalog.ts';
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
  queue = new Map<string, Log>();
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
      const [id, log] = queue.entries().next().value!;
      queue.delete(id);
      try {
        if (id.startsWith('opencode:')) await collectOpenCode(store, id, log.path);
        else await collect(store, id, log.path);
      } catch {
        store.status(id, 'error');
      }
      await pause(20);
    }
  } finally {
    draining = false;
  }
}
function enqueue(id: string, log: Log, priority = false) {
  queue.set(id, log);
  if (priority) {
    const jobs = [...queue];
    queue.clear();
    queue.set(id, log);
    for (const [k, v] of jobs) queue.set(k, v);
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
    if (!all && [...targets].every((a) => paths.has(byAgent.get(a) || ''))) {
      for (const a of targets) {
        const id = byAgent.get(a)!;
        enqueue(id, paths.get(id)!, true);
      }
      void drain();
      return;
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
    const agents: Agent[] = [];
    let cursor: string | undefined;
    if (all) {
      for (let i = 0; i < 100; i++) {
        const page = await api.agents.list({ filter: { includeArchived: true }, page: { limit: 100, cursor } });
        agents.push(...page.entries.map((e) => e.agent));
        if (!page.pageInfo.hasMore || !page.pageInfo.nextCursor) break;
        cursor = page.pageInfo.nextCursor;
      }
    } else {
      for (const id of targets) {
        const a = (await api.agents.ref(id).refresh())?.agent;
        if (a) agents.push(a);
      }
    }
    const sessions = attribute(agents, data);
    const enabled = (await api.providers.snapshot()).entries.filter((e) => e.enabled !== false).map((e) => e.provider);
    store.set('providers', JSON.stringify(enabled));

    for (const s of sessions) {
      const p = data.projects.find((p) => p.configPath === s.project);
      if (p && p.displayName !== 'Workspace') s.projectName = p.displayName;
    }
    store.sessions(sessions);
    const wanted = new Set<string>();
    for (const s of sessions) {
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
    let discoveryError = false;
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
    if (all) store.markLegacyCodex(codexFormat);
    if (all) {
      paths = found;
      for (const id of queue.keys()) if (!wanted.has(id)) queue.delete(id);
    } else for (const [id, log] of found) paths.set(id, log);
    for (const id of wanted) if (!found.has(id) && !store.state(id)) store.status(id, 'error');
    for (const [id, log] of [...found].sort((a, b) => b[1].mtime - a[1].mtime)) enqueue(id, log);
    for (const agent of targets) {
      const id = byAgent.get(agent);
      if (id && found.has(id)) enqueue(id, found.get(id)!, true);
    }
    store.set('syncError', discoveryError ? '1' : '');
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
