import { randomUUID } from 'node:crypto';
import type { Observation } from './observation.ts';
import { inspectRepository } from './production-coverage.ts';
import { withBackgroundGit } from './git.ts';
import { hash, stable, WorkbenchError, type Json } from './storage.ts';
import { workspaceInstanceKey } from '../../shared/workspace-lineage.ts';
import type { RawStatus } from './repository-status.ts';
import { readActivityHead, readActivityReferenceState } from './activity-head.ts';
import { awaitSharedRead, checkReadActive } from './read-cancellation.ts';

type Context = { workspace: Json; repo: Json; path: string };

// Only consult the fallback branch if the primary is absent. Once selected,
// unrelated changes to origin/master must not evict origin/main comparisons.
async function comparisonRefs(path: string, productionRef?: string, signal?: AbortSignal) {
  const head = await readActivityHead(path, signal);
  let ref = productionRef || 'origin/main';
  let selected = await readActivityReferenceState(head.commonDir, ref);
  if (!productionRef && selected.kind === 'missing') {
    ref = 'origin/master';
    selected = await readActivityReferenceState(head.commonDir, ref);
  }
  checkReadActive(signal);
  return { head, selected, token: stable([head.token, ref, selected]) };
}

/** Production coverage is derived Git data in the existing shared observation
 * cache. Producers own cancellation; a departing panel cannot cancel a peer. */
export class ProductionReads {
  private closed = false;
  private producers = new Set<AbortController>();
  private observation: Observation;

  constructor(observation: Observation) {
    this.observation = observation;
  }

  async read(context: Context, productionRef: string | undefined, signal?: AbortSignal, committedOnly = false) {
    checkReadActive(signal);
    if (this.closed) throw new WorkbenchError('observer_closed', 'Production reader closed');
    const { workspace, repo, path } = context;
    const o = this.observation;
    const instance = workspaceInstanceKey(workspace as Json & { id: string });
    const { head, selected, token } = await comparisonRefs(path, productionRef, signal);
    const epoch = o.cache.workspaceEpoch(workspace.id);
    const change = o.scheduler.sourceChange(path);
    // An immutable commit comparison has no working-tree dependency. Re-read
    // HEAD and production refs every time, including when no watcher is active.
    const reusable =
      selected.kind === 'resolved' && (committedOnly ? head.batchable : o.scheduler.canReuseSource(workspace.id, path));
    const version = reusable
      ? hash(
          stable([
            o.scheduler.instanceId,
            committedOnly ? 'committed' : o.scheduler.statusToken(path),
            Math.floor(Date.now() / 900_000),
            token,
          ]),
        )
      : randomUUID();
    const key =
      'production:v8:' +
      hash(
        stable([instance, path, repo.id, repo.repoPath, repo.baseSha, productionRef, version, committedOnly, epoch]),
      );
    const value = await awaitSharedRead(
      () =>
        o.cache.read(
          key,
          version,
          async () => {
            if (this.closed) throw new WorkbenchError('observer_closed', 'Production reader closed');
            const abort = new AbortController();
            this.producers.add(abort);
            const timer = setTimeout(() => abort.abort(), 30_000);
            timer.unref();
            try {
              const git = o.refresh.sourceGit({ workspace, path }, Date.now() + 25_000, abort.signal);
              if ((await git.root()) !== path)
                throw new WorkbenchError('repository_root_mismatch', 'Expected recorded repository root');
              let status: RawStatus | undefined;
              if (!committedOnly) {
                try {
                  status = await o.status.read(
                    workspace.id,
                    path,
                    repo.role === 'gitlink-root',
                    instance,
                    abort.signal,
                  );
                } catch {
                  checkReadActive(abort.signal);
                  // The inspector can still read a compact status from this worktree.
                }
              }
              const result = await withBackgroundGit(() =>
                inspectRepository(
                  git,
                  {
                    repositoryId: repo.id,
                    repoPath: repo.repoPath || repo.id,
                    baseSha: repo.baseSha,
                    productionRef,
                    committedOnly,
                  },
                  status?.rows,
                ),
              );
              // Git resolves refs before inspecting blobs. A fetch or a commit
              // during that work must not return or cache a stale comparison.
              checkReadActive(abort.signal);
              if (selected.kind === 'resolved') {
                const current = await comparisonRefs(path, productionRef, abort.signal);
                if (
                  current.token !== token ||
                  (head.head && result.coverage.head && result.coverage.head !== head.head) ||
                  (result.coverage.productionSha && result.coverage.productionSha !== selected.sha)
                ) {
                  throw new WorkbenchError('observation_superseded', 'Git references changed during comparison');
                }
              }
              if (
                o.cache.workspaceEpoch(workspace.id) !== epoch ||
                (!committedOnly && change !== o.scheduler.sourceChange(path))
              )
                throw new WorkbenchError('observation_superseded', 'Workspace changed during comparison');
              const state = result.committedFingerprint ? 'ready' : 'partial';
              return {
                ...result,
                observation: { state, observedAt: new Date().toISOString() },
                sourceVersion: version,
              };
            } finally {
              clearTimeout(timer);
              this.producers.delete(abort);
            }
          },
          true,
          true,
          { workspaceId: workspace.id, repoPath: path },
        ),
      signal,
    );
    return structuredClone(value);
  }

  close() {
    this.closed = true;
    for (const abort of this.producers) abort.abort();
  }
}
