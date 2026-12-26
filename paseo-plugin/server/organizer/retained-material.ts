import type { WorkspaceAnalysis, WorkspaceMaterial } from '../../shared/organizer.ts';
import { organizerHash } from './storage.ts';

/** Only object identities cross the observer boundary. Repository paths,
 * branches and cleanup heads are resolved from the validated project record. */
export function retainedSource(row: WorkspaceAnalysis | undefined) {
  if (!row?.retired) return;
  const material = row.material;
  if (material.instance !== row.key) throw Error('organizer_source_changed');
  return {
    id: material.workspaceId,
    instance: row.key,
    historyOnly: !!row.retired.historyOnly,
    repositories: material.repositories.map(({ repositoryId, baseSha, head }) => ({ repositoryId, baseSha, head })),
  };
}

export function retainedActivity(row: WorkspaceAnalysis, material: WorkspaceMaterial) {
  // A lifecycle change is not a new commit or a reason to reorder title inputs.
  return row.material.committedFingerprint && material.committedFingerprint === row.material.committedFingerprint
    ? row.material.latestCommitAt
    : material.activityAt || row.material.latestCommitAt || null;
}

/** Do not replay an old working diff or turn stale coverage into fresh proof.
 * An unavailable Git object does not erase an already verified summary. */
export function historicalMaterial(row: WorkspaceAnalysis, scopeKey: string): WorkspaceMaterial {
  const material = structuredClone(row.material);
  if (material.evidence.some((e) => e.working) || material.repositories.some((r) => r.dirty)) {
    material.evidence = material.evidence.filter((e) => !e.working);
    material.fingerprint = organizerHash([
      material.committedFingerprint,
      material.taskBrief,
      material.taskKind,
      material.evidence.filter(
        (e) => e.kind === 'note' || e.kind === 'goal' || (!material.committedFingerprint && e.kind === 'commit'),
      ),
    ]);
  }
  // Losing access to Git is not rollback evidence. Preserve a previously
  // verified full deployment separately from the current (unknown) coverage.
  const changes = material.repositories.filter((r) => r.committedState !== 'discussion');
  if (
    material.state === 'deployed' &&
    changes.length &&
    changes.every(
      (r) =>
        r.committedState === 'deployed' &&
        r.head &&
        r.productionSha &&
        !r.referenceUnavailable &&
        r.coverageComplete !== false &&
        Number.isFinite(Date.parse(r.observedAt)),
    )
  ) {
    material.priorDeployment = {
      at: changes.map((r) => r.observedAt).sort()[0],
      revisions: Object.fromEntries(changes.map((r) => [r.repositoryId, r.productionSha!])),
    };
  }
  material.scopeKey = scopeKey;
  material.complete = false;
  material.state = 'unknown';
  material.repositories = material.repositories.map((r) => ({
    repositoryId: r.repositoryId,
    repoPath: r.repoPath,
    head: r.head,
    baseSha: r.baseSha,
    productionRef: r.productionRef,
    state: 'unknown',
    committedState: 'unknown',
    dirty: false,
    referenceUnavailable: true,
    reason: '仅有历史摘要，无法核对提交',
    observedAt: r.observedAt,
    covered: 0,
    pending: 0,
    uncertain: 0,
  }));
  return material;
}
