import { workspaceInstanceKey } from '../../shared/workspace-lineage.ts';
import { mapBounded } from '../bounded-map.ts';
import { Git, withBackgroundGit } from './git.ts';
import type { Observation } from './observation.ts';
import { factsForRepositories, productionBranch, type RepositoryScope } from './organizer-facts.ts';
import { awaitSharedRead, checkReadActive } from './read-cancellation.ts';
import { canonical, hash, stable, type Json } from './storage.ts';

const commitId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(value);

/** Never resolve a removed checkout or read the source checkout's HEAD/status.
 * Old records have no cleanup SHA. Accept only the previously observed commit,
 * with the same base and a retained branch that still contains that commit. */
export async function retainedScope(
  o: Observation,
  workspaceId: string,
  saved: Json,
  signal?: AbortSignal,
): Promise<RepositoryScope & { snapshotOnly: boolean }> {
  const record = await awaitSharedRead(
    () => o.workspaces.observationRecords.request('get', { workspaceId }, true),
    signal,
  );
  if (
    record.id !== workspaceId ||
    record.managed === false ||
    record.state !== 'removed' ||
    !saved.instance ||
    saved.instance !== workspaceInstanceKey(record)
  )
    throw Error('workspace_instance_changed');
  const deadline = Date.now() + 8000;
  const repositories = await mapBounded(record.repositories as Json[], 2, async (repo): Promise<Json> => {
    checkReadActive(signal);
    const previous = Array.isArray(saved.repositories)
      ? saved.repositories.find((r: Json) => r.repositoryId === repo.id && r.baseSha === repo.baseSha)
      : undefined;
    const pinned = repo.retainedHead ?? previous?.head;
    if (!commitId(pinned) || !commitId(repo.baseSha)) return { ...repo, retainedHead: null };
    const git = new Git(repo.sourcePath, o.workspaces.config.gitTimeout, deadline, signal);
    const verified = await withBackgroundGit(async () => {
      try {
        if ((await git.root()) !== canonical(repo.sourcePath) || (await git.commit(pinned)) !== pinned) return false;
        if (repo.retainedHead) return true;
        if (!repo.branch) return false;
        if (
          repo.baseSha !== pinned &&
          (await git.run(['merge-base', '--is-ancestor', repo.baseSha, pinned], false)).code !== 0
        )
          return false;
        const tip = await git.commit('refs/heads/' + repo.branch);
        return tip === pinned || (await git.run(['merge-base', '--is-ancestor', pinned, tip], false)).code === 0;
      } catch {
        checkReadActive(signal);
        return false;
      }
    });
    return { ...repo, retainedHead: verified ? pinned : null };
  });
  return {
    workspace: { ...record, repositories },
    paths: repositories.map((r) => r.sourcePath),
    snapshotOnly: !repositories.length || repositories.some((r) => !r.retainedHead),
  };
}

/** Revision expressions relative to a checkout cannot be reinterpreted in
 * the source repository after the checkout has gone. */
export function retainedProductionRef(ref: string) {
  return !!ref && !/^(?:HEAD|[A-Z_]+_HEAD|@)$/.test(ref) && !/[~^:{}]/.test(ref);
}

export async function retainedFacts(
  o: Observation,
  id: string,
  saved: Json,
  branches: Record<string, string>,
  signal?: AbortSignal,
) {
  if (saved.historyOnly) {
    // A stale catalog cannot authorize a replacement or a restored checkout.
    // A missing record is usable only as historical evidence, without Git.
    try {
      await awaitSharedRead(() => o.workspaces.observationRecords.request('get', { workspaceId: id }, true), signal);
    } catch (error) {
      checkReadActive(signal);
      if ((error as { code?: string }).code !== 'workspace_missing') throw error;
      const scopeKey = hash(stable([saved.instance, 'history']));
      return {
        ready: true,
        scopeKey,
        commitKey: scopeKey,
        productionKey: 'unavailable',
        snapshotOnly: true,
        repositories: [],
      };
    }
    throw Error('workspace_instance_changed');
  }
  const { workspace, snapshotOnly } = await retainedScope(o, id, saved, signal);
  const scopeKey = await awaitSharedRead(() => o.workspaces.workflow.scopeKey(workspace), signal);
  if (snapshotOnly) {
    // A verified record can still supply a saved summary without claiming any
    // current deployment status. A missing/replaced record fails above.
    return {
      ready: true,
      snapshotOnly,
      scopeKey,
      repositories: [],
      commitKey: hash(stable([saved.instance, 'snapshot'])),
      productionKey: 'unavailable',
    };
  }
  const repositories = await mapBounded(workspace.repositories, 2, async (repo) => {
    const selected = productionBranch(o, repo, branches);
    const git = new Git(repo.sourcePath, o.workspaces.config.gitTimeout, Date.now() + 5000, signal);
    let productionRef = selected || 'origin/main',
      productionSha: string | undefined;
    for (const ref of selected ? [selected] : ['origin/main', 'origin/master']) {
      if (!retainedProductionRef(ref)) continue;
      try {
        productionSha = await withBackgroundGit(() => git.commit(ref));
        productionRef = ref;
        break;
      } catch {
        checkReadActive(signal);
      }
    }
    return {
      repositoryId: repo.id,
      repoPath: repo.repoPath,
      baseSha: repo.baseSha,
      head: repo.retainedHead,
      productionRef,
      productionSha,
      dirty: false,
      working: [],
    };
  });
  return factsForRepositories(repositories, scopeKey);
}
