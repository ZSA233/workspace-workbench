import { join } from 'node:path';
import { mapBounded } from '../bounded-map.ts';
import { lstat } from '../io/fs-promises.ts';
import { workspaceInstanceKey } from '../../shared/workspace-lineage.ts';
import { readActivityHead, readActivityReferenceState } from './activity-head.ts';
import { Git, withBackgroundGit } from './git.ts';
import type { Observation } from './observation.ts';
import { awaitSharedRead, checkReadActive } from './read-cancellation.ts';
import { hash, stable, type Json } from './storage.ts';
import type { RawStatus } from './repository-status.ts';

export function productionBranch(o: Observation, repo: Json, branches: Record<string, string>) {
  const configured = o.workspaces.config.repositories.find((r) => r.id === repo.id || r.path === repo.sourcePath);
  return branches[repo.sourcePath] || branches[configured?.path || ''] || branches[repo.id] || branches[repo.repoPath];
}

// Only conventional shared refs are common to linked worktrees. A Git fallback
// such as HEAD or a revision expression must use the selected checkout.
function referenceReader(o: Observation, signal?: AbortSignal) {
  const refs = new Map<string, ReturnType<typeof readActivityReferenceState>>();
  return async (path: string, commonDir: string, ref: string) => {
    const key = JSON.stringify([commonDir, ref]);
    let read = refs.get(key);
    if (!read) {
      read = readActivityReferenceState(commonDir, ref);
      refs.set(key, read);
    }
    try {
      const state = await awaitSharedRead(() => read, signal);
      if (state.kind === 'resolved') return state.sha;
      if (state.kind === 'missing') return;
      return await withBackgroundGit(() =>
        new Git(path, o.workspaces.config.gitTimeout, Date.now() + 5000, signal).commit(ref),
      );
    } catch {
      checkReadActive(signal);
      return;
    }
  };
}

function workingFiles(path: string, status: RawStatus, signal?: AbortSignal) {
  return awaitSharedRead(
    () =>
      mapBounded(status.rows.slice(0, 80), 8, async ([code, name]) => {
        checkReadActive(signal);
        try {
          const stat = await lstat(join(path, name.split('\0')[0]));
          return [code, name, stat.size, stat.mtimeMs, stat.ctimeMs];
        } catch {
          return [code, name, 'missing'];
        }
      }),
    signal,
  );
}

export type RepositoryScope = {
  workspace: Json & { id: string; repositories: Json[] };
  paths: string[];
};

export function repositoryScope(o: Observation, workspaceId: string, signal?: AbortSignal, background = true) {
  return awaitSharedRead<RepositoryScope>(
    () => o.workspaces.observationRecords.request('contexts', { workspaceId }, background),
    signal,
  );
}

/** One reference lookup per common Git directory in this request. Fresh reads
 * additionally include private fields for the demand coordinator. */
export function workspaceFactsReader(
  o: Observation,
  branches: Record<string, string>,
  signal?: AbortSignal,
  fresh: boolean | 'force' = false,
) {
  const resolveRef = referenceReader(o, signal);
  return async ({ workspace: w, paths }: RepositoryScope) => {
    checkReadActive(signal);
    const repositories: Json[] = [];
    const instance = workspaceInstanceKey(w as Json & { id: string });
    for (const [index, repo] of w.repositories.entries()) {
      checkReadActive(signal);
      try {
        const path = paths[index];
        const head = await awaitSharedRead(() => readActivityHead(path, signal), signal);
        const selected = productionBranch(o, repo, branches);
        let productionRef = selected || 'origin/main';
        let productionSha = await resolveRef(path, head.commonDir, productionRef);
        if (!selected && !productionSha) {
          productionRef = 'origin/master';
          productionSha = await resolveRef(path, head.commonDir, productionRef);
        }
        const args = [w.id, path, repo.role === 'gitlink-root', instance, signal] as const;
        const status = await awaitSharedRead(
          () => (fresh ? o.status.refresh(...args, fresh === 'force') : o.status.read(...args)),
          signal,
        );
        const current =
          head.head ||
          (await awaitSharedRead(
            () =>
              withBackgroundGit(() => new Git(path, o.workspaces.config.gitTimeout, Date.now() + 5000, signal).head()),
            signal,
          ));
        repositories.push({
          repositoryId: repo.id,
          repoPath: repo.repoPath || repo.id,
          sourcePath: repo.sourcePath,
          ...(fresh ? { path, commonDir: head.commonDir, headToken: head.token, rawStatus: status } : {}),
          baseSha: repo.baseSha,
          head: current,
          productionRef,
          productionSha,
          dirty: status.rows.length > 0,
          working: await workingFiles(path, status, signal),
          statusVersion: status.version,
        });
      } catch (error) {
        checkReadActive(signal);
        repositories.push({
          repositoryId: repo.id,
          repoPath: repo.repoPath || repo.id,
          error: error instanceof Error ? error.message : 'git_facts_unavailable',
        });
      }
    }
    return factsForRepositories(repositories, await awaitSharedRead(() => o.workspaces.workflow.scopeKey(w), signal));
  };
}

export function factsForRepositories(repositories: Json[], scopeKey: string) {
  const ready = repositories.length > 0 && repositories.every((r) => r.head && r.baseSha && !r.error);
  return {
    ready,
    repositories,
    scopeKey,
    workingKey: hash(stable(repositories.map((r) => [r.repositoryId, r.working]))),
    commitKey: ready ? hash(stable(repositories.map((r) => [r.repositoryId, r.baseSha, r.head]))) : undefined,
    productionKey: hash(stable(repositories.map((r) => [r.repositoryId, r.productionRef, r.productionSha]))),
    observedAt: new Date().toISOString(),
  };
}
