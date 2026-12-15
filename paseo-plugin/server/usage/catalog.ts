import { readdir, readFile, stat, realpath } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { registeredProjects, withProject } from '../projects.ts';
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
    roots.push({ project, root: p.sourceRoot, wid: 'main', workspace: 'main', name: main });
    for (const file of await readdir(p.recordsRoot, { withFileTypes: true }).catch(() => [])) {
      if (!file.isFile() || !file.name.endsWith('.json')) continue;
      try {
        const w = JSON.parse(await readFile(join(p.recordsRoot, file.name), 'utf8'));
        if (!w.id || !w.treePath || w.state === 'removed') continue;
        roots.push({
          project,
          root: resolve(w.treePath),
          wid: w.id,
          workspace: digest(workspaceInstanceKey(w)),
          name: w.displayName || w.id,
          creator: w.creator?.agentId,
        });
      } catch {}
    }
    try {
      const ledger = new OrganizerStore(p).read();
      for (const target of Object.values(ledger.targets)) {
        for (const [instance, link] of Object.entries(target.workspaceLinks || {})) {
          if (link.source !== 'manual') continue;
          const w = roots.find(
            (r) => r.project === project && r.wid === link.workspaceId && r.workspace === digest(instance),
          );
          if (!w) continue;
          const key = JSON.stringify([target.id, link.included]);
          bindings.set(key, [...(bindings.get(key) || []), w]);
        }
      }
    } catch {
      /* Keep native evidence available if the optional ledger is missing. */
    }
    try {
      for (const b of withProject({ projectConfig: project }, allAgentBindings)) {
        const w = roots.find((w) => w.project === project && w.wid === b.workspaceId);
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
  for (const a of agents) {
    const cwd = resolve(a.cwd),
      native = a.runtimeInfo?.sessionId;
    const choices = data.roots
      .filter((w) => cwd === w.root || cwd.startsWith(w.root + sep))
      .sort((a, b) => b.root.length - a.root.length);
    const excluded = data.bindings.get(JSON.stringify([a.workspaceId, false])) || [];
    const manual = (data.bindings.get(JSON.stringify([a.workspaceId, true])) || []).filter((w) =>
      choices.some((c) => c.project === w.project),
    );
    const bound = manual.length
      ? manual
      : (data.bindings.get(JSON.stringify([a.id, a.cwd, a.workspaceId])) || []).filter((w) => !excluded.includes(w));
    const created = data.roots.filter(
      (w) => !excluded.includes(w) && w.creator === a.id && w.project === choices[0]?.project,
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
export type Log = { path: string; mtime: number };
export async function locate(wanted?: Set<string>) {
  const found = new Map<string, Log>();
  const home = await realpath(process.env.CODEX_HOME || join(homedir(), '.codex')).catch(() => '');
  if (!home || wanted?.size === 0) return found;
  async function walk(root: string, level: number) {
    for (const f of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      const path = join(root, f.name);
      if (f.isDirectory() && level > 0 && /^\d{2,4}$/.test(f.name)) await walk(path, level - 1);
      if (!f.isFile()) continue;
      const match = /([a-f0-9]{8}-[a-f0-9-]{27})\.jsonl(?:\.zst)?$/i.exec(f.name);
      if (!match) continue;
      const id = 'codex:' + match[1];
      if (wanted && !wanted.has(id)) continue;
      const mtime = (await stat(path).catch(() => null))?.mtimeMs;
      if (mtime && (found.get(id)?.mtime || 0) < mtime) found.set(id, { path, mtime });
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
