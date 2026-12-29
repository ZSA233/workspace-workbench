import { readdir, readFile, lstat, realpath } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { projectDirectory, registeredProjects, resolveProject } from '../projects.ts';
import { mapBounded } from '../bounded-map.ts';
import { OrganizerStore } from '../organizer/storage.ts';
import { allAgentBindings } from '../legacy-session-links.ts';
import { workspaceInstanceKey } from '../../shared/workspace-lineage.ts';
import { digest } from './quota.ts';
import type { Session } from './store.ts';
export type Agent = {
  id: string;
  title?: string | null;
  provider: string;
  cwd: string;
  workspaceId?: string | null;
  runtimeInfo?: { sessionId?: string | null } | null;
};
type AgentPage = {
  entries: readonly { agent: Agent }[];
  pageInfo: { hasMore: boolean; nextCursor?: string | null };
};

// Guard both cyclic cursors and unbounded pagination. Partial listings can
// supply valid sessions, but must not retire the previous live routing map.
export async function agentCensus(list: (cursor?: string) => Promise<AgentPage>) {
  const agents: Agent[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 100; page++) {
    const { entries, pageInfo } = await list(cursor);
    agents.push(...entries.map((entry) => entry.agent));
    if (!pageInfo.hasMore) return { agents, complete: true };
    const next = pageInfo.nextCursor;
    if (!next || seen.has(next)) break;
    seen.add(next);
    cursor = next;
  }
  return { agents, complete: false };
}

type Work = { root: string; project: string; wid: string; workspace: string; name: string; creator?: string };
export async function catalog() {
  const roots: Work[] = [],
    bindings = new Map<string, Work[]>(),
    projects = registeredProjects();
  for (const p of projects) {
    const project = p.configPath;
    let main = 'Main workspace';
    try {
      main = JSON.parse(await readFile(project, 'utf8')).mainWorkspace?.displayName || main;
    } catch {}
    const primary = { project, root: projectDirectory(p), wid: 'main', workspace: 'main', name: main };
    roots.push(primary);
    for (const root of p.routing?.linked ?? []) {
      try {
        if (resolveProject({directory:root}, projects).configPath === project) roots.push({...primary, root});
      } catch { /* A missing or ambiguous link cannot attribute sessions. */ }
    }
    const files = await readdir(p.recordsRoot, { withFileTypes: true }).catch(() => []);
    const workspaces = await mapBounded(files, 4, async (file): Promise<Work | undefined> => {
      if (!file.isFile() || !file.name.endsWith('.json')) return;
      try {
        const w = JSON.parse(await readFile(join(p.recordsRoot, file.name), 'utf8'));
        if (!w.id || !w.treePath || w.state === 'removed') return;
        return {
          project,
          root: resolve(w.treePath),
          wid: w.id,
          workspace: digest(workspaceInstanceKey(w)),
          name: w.displayName || w.id,
          creator: w.creator?.agentId,
        };
      } catch {
        return;
      }
    });
    const byId = new Map<string, Work>();
    byId.set('main', primary);
    for (const w of workspaces) {
      if (!w) continue;
      roots.push(w);
      if (!byId.has(w.wid)) byId.set(w.wid, w);
    }
    try {
      const targets = new OrganizerStore(p).targets();
      for (const target of Object.values(targets)) {
        for (const [instance, link] of Object.entries(target.workspaceLinks || {})) {
          if (link.source !== 'manual') continue;
          const w = byId.get(link.workspaceId);
          if (!w || w.workspace !== digest(instance)) continue;
          const key = JSON.stringify([target.id, link.included]);
          bindings.set(key, [...(bindings.get(key) || []), w]);
        }
      }
    } catch {
      /* Keep native evidence available if the optional ledger is missing. */
    }
    try {
      for (const b of allAgentBindings(p)) {
        const w = byId.get(b.workspaceId);
        const k = JSON.stringify([b.agentId, b.cwd, b.paseoWorkspaceId]);
        if (w) bindings.set(k, [...(bindings.get(k) || []), w]);
      }
    } catch {}
  }
  return { roots, bindings, projects };
}
export function attribute(agents: Agent[], data: Awaited<ReturnType<typeof catalog>>) {
  const sessions = new Map<string, Session>(),
    conflicts = new Set<string>();
  const roots = new Map<string, Work[]>(),
    creators = new Map<string, Work[]>();
  for (const w of data.roots) {
    const same = roots.get(w.root);
    if (same) same.push(w);
    else roots.set(w.root, [w]);
    if (!w.creator) continue;
    const created = creators.get(w.creator);
    if (created) created.push(w);
    else creators.set(w.creator, [w]);
  }
  for (const a of agents) {
    const cwd = resolve(a.cwd),
      native = a.runtimeInfo?.sessionId;
    const choices: Work[] = [];
    for (let path = cwd; ; path = dirname(path)) {
      const matching = roots.get(path);
      if (matching) choices.push(...matching);
      if (dirname(path) === path) break;
    }
    const excluded = data.bindings.get(JSON.stringify([a.workspaceId, false])) || [];
    const manual = (data.bindings.get(JSON.stringify([a.workspaceId, true])) || []).filter((w) =>
      choices.some((c) => c.project === w.project),
    );
    const bound = manual.length
      ? manual
      : (data.bindings.get(JSON.stringify([a.id, a.cwd, a.workspaceId])) || []).filter((w) => !excluded.includes(w));
    const created = (creators.get(a.id) || []).filter(
      (w) => !excluded.includes(w) && w.project === choices[0]?.project,
    );
    // A creator may create multiple workspaces from one session. A matching
    // checked-out tree is more specific than the historical creation metadata.
    const exactTree = choices.filter((w) => w.wid !== 'main' && w.root.length === choices[0].root.length);
    const candidates = bound.length
      ? bound
      : exactTree.length
        ? exactTree
        : created.length
          ? created
          : choices.filter((w) => w.root.length === choices[0].root.length);
    const first = candidates[0];
    if (!first || candidates.some((c) => c.project !== first.project)) continue;
    const id = a.provider + ':' + (native || 'pending:' + a.id);
    if (conflicts.has(id)) continue;
    const old = sessions.get(id);
    if (old && old.project !== first.project) {
      sessions.delete(id);
      conflicts.add(id);
      continue;
    }
    const conflict = candidates.length > 1 || (old && old.workspace !== first.workspace);
    const unknown =
      !bound.length &&
      !created.length &&
      first.wid === 'main' &&
      data.projects.some(
        (p) => p.configPath === first.project && (cwd === p.treesRoot || cwd.startsWith(p.treesRoot + sep)),
      );
    const w = conflict
      ? { workspace: 'conflict', wid: '', name: '归属待核对' }
      : unknown
        ? { workspace: 'unknown', wid: '', name: '未归属 Workspace' }
        : first;
    sessions.set(id, {
      id,
      title: a.title || old?.title,
      provider: a.provider,
      project: first.project,
      workspace: w.workspace,
      wid: w.wid,
      name: w.name,
      agents: [...(old?.agents || []), a.id],
    });
  }
  return [...sessions.values()];
}
export type Log = { path: string; mtime: number; file?: string; size?: number };
export async function locate(wanted?: Set<string>) {
  const found = new Map<string, Log>();
  if (wanted?.size === 0) return found;
  const home = await realpath(process.env.CODEX_HOME || join(homedir(), '.codex')).catch(() => '');
  if (!home) return found;
  async function walk(root: string, level: number) {
    const files: Array<{ id: string; path: string }> = [];
    for (const f of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      const path = join(root, f.name);
      if (f.isDirectory() && level > 0 && /^\d{2,4}$/.test(f.name)) await walk(path, level - 1);
      if (!f.isFile()) continue;
      const match = /([a-f0-9]{8}-[a-f0-9-]{27})\.jsonl(?:\.zst)?$/i.exec(f.name);
      if (!match) continue;
      const id = 'codex:' + match[1];
      if (!wanted || wanted.has(id)) files.push({ id, path });
    }
    const stats = await mapBounded(files, 4, ({ path }) => lstat(path).catch(() => null));
    for (const [index, { id, path }] of files.entries()) {
      const info = stats[index];
      if (info?.isFile() && (found.get(id)?.mtime || 0) < info.mtimeMs) {
        found.set(id, { path, mtime: info.mtimeMs, file: info.dev + ':' + info.ino, size: info.size });
      }
    }
  }
  for (const [folder, depth] of [
    ['sessions', 3],
    ['archived_sessions', 0],
  ] as const) {
    const root = join(home, folder);
    if ((await realpath(root).catch(() => null)) === root) await walk(root, depth);
  }
  return found;
}
