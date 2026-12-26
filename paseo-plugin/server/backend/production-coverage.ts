import { comparisonPatches, laterPatch } from './production-patches.ts';
import { productionBranch, repositoryScope } from './organizer-facts.ts';
import { mapBounded } from '../bounded-map.ts';
import { checkReadActive } from './read-cancellation.ts';
import { workspaceInstanceKey } from '../../shared/workspace-lineage.ts';
import {
  aggregateRepositoryCoverage,
  type OrganizerEvidence,
  type RepositoryCoverage,
  type WorkspaceMaterial,
} from '../../shared/organizer.ts';
import { Git, withBackgroundGit } from './git.ts';
import { retainedProductionRef, retainedScope } from './retained-commits.ts';
import { readWorkspaceUsage } from '../../shared/workspace-usage.ts';
import { hash, stable, type Json } from './storage.ts';
import type { Observation } from './observation.ts';
import { materialFile } from './material-files.ts';
import { retainedRequirementEdits, textPatchCoverage } from './production-text.ts';
export { textPatchCoverage } from './production-text.ts';
import { publishedRequirement } from './production-publication.ts';

import {
  changedPaths,
  netChanges,
  type BlobComparison,
  comparisonSizes,
  maxEvidenceBytes,
  productionTree,
  type ProductionChange as Change,
} from './production-tree.ts';
const missing = (oid: string) => /^0+$/.test(oid);
// For cherry-picks and squashes without an integration proof, check exact
// objects first. Only mismatched regular blobs need a text comparison.
async function compareContent(
  git: Git,
  coverage: RepositoryCoverage,
  base: string,
  head: string,
  production: string,
  changes: Change[],
  coverageComplete: boolean,
) {
  const productionIsAncestor = (await git.run(['merge-base', '--is-ancestor', production, head], false)).code === 0;
  if (changes.length > 160) coverageComplete = false;
  const candidates = changes.slice(0, 160);
  const tree = await productionTree(
    git,
    production,
    candidates.map((c) => c.path),
  );
  const sizes = await comparisonSizes(
    git,
    candidates.filter((c) => tree.get(c.path)?.oid !== c.before),
    tree,
  );
  const checks: BlobComparison[] = [];
  for (const change of candidates) {
    const entry = tree.get(change.path),
      productionOid = entry?.oid;
    if (missing(change.after) && !productionOid) {
      coverage.covered++;
      continue;
    }
    if (productionOid === change.after && entry?.mode === change.mode) {
      coverage.covered++;
      continue;
    }
    if (productionOid === change.before || (!productionOid && missing(change.before))) {
      coverage.pending++;
      continue;
    }
    if (
      !productionOid ||
      missing(change.after) ||
      change.mode === '160000' ||
      change.mode === '120000' ||
      entry?.mode !== change.mode
    ) {
      coverage.uncertain++;
      continue;
    }
    const size = sizes.get(productionOid);
    if (size === undefined || size > maxEvidenceBytes) {
      coverage.uncertain++;
      continue;
    }
    checks.push({ change, productionOid });
  }
  for await (const item of comparisonPatches(git, { base, head, production }, checks, sizes, 'equivalence')) {
    const { change, production: content, patch } = item;
    if (patch === undefined) {
      coverage.uncertain++;
      continue;
    }
    let state = textPatchCoverage(patch, content);
    if (state === 'unknown') {
      // Verify actual edit positions rather than requiring all old context to
      // survive or trusting commit reachability after a rollback.
      if ((sizes.get(change.after) ?? Infinity) <= maxEvidenceBytes) {
        const committed = await git.run(['cat-file', 'blob', change.after], true, { maxBytes: maxEvidenceBytes });
        const later = await laterPatch(git, item);
        if (later !== undefined && retainedRequirementEdits(patch, later, committed.stdout, content)) state = 'covered';
      }
    }
    if (state === 'covered') coverage.covered++;
    else if (state === 'pending' || productionIsAncestor) coverage.pending++;
    else coverage.uncertain++;
  }
  coverage.coverageComplete = coverageComplete && coverage.uncertain === 0;
  coverage.committedState =
    coverage.pending - (coverage.dirty ? 1 : 0) > 0 ? 'pending' : coverage.coverageComplete ? 'deployed' : 'unknown';
  if (!coverage.coverageComplete) coverage.reason = '部分代码变化尚未核实';
  coverage.state = coverage.pending
    ? coverage.covered
      ? 'partial'
      : 'pending'
    : !coverageComplete || coverage.uncertain
      ? 'unknown'
      : 'deployed';
  if (coverage.committedState === 'deployed') coverage.publication = { basis: 'equivalent-patch' };
}

export async function inspectRepository(
  git: Git,
  input: { repositoryId: string; repoPath: string; baseSha?: string; productionRef?: string; committedOnly?: boolean; retainedHead?: string },
  sharedStatus?: Array<[string, string]>,
): Promise<{
  coverage: RepositoryCoverage;
  evidence: OrganizerEvidence[];
  fingerprint: string;
  committedFingerprint?: string;
  activityAt: string;
  complete: boolean;
}> {
  const coverage: RepositoryCoverage = {
    repositoryId: input.repositoryId,
    repoPath: input.repoPath,
    productionRef: input.productionRef || '',
    state: 'unknown',
    committedState: 'unknown',
    covered: 0,
    pending: 0,
    uncertain: 0,
    dirty: false,
    observedAt: new Date().toISOString(),
  };
  const evidence: OrganizerEvidence[] = [];
  let activityAt = '',
    complete = true,
    coverageComplete = true,
    sourceFingerprint: string | undefined;
  try {
    const head = (coverage.head = await git.commit(input.retainedHead || 'HEAD'));
    if (!input.baseSha) throw Error('创建基线缺失');
    const base = (coverage.baseSha = await git.commit(input.baseSha));
    let defaultProduction: string | undefined;
    if (!coverage.productionRef) {
      for (const ref of ['origin/main', 'origin/master']) {
        try {
          defaultProduction = await git.commit(ref);
          coverage.productionRef = ref;
          break;
        } catch {}
      }
    }
    const status = input.committedOnly || input.retainedHead ? [] : sharedStatus || (await git.status(false, false, true));
    coverage.dirty = status.length > 0;
    if (coverage.dirty) coverage.pending++;
    const own = await git.run(
      ['log', '--first-parent', '--no-merges', '--format=%H%x00%cI%x00%s', '--max-count=41', `${base}..${head}`, '--'],
      true,
      { maxBytes: 32768 },
    );
    const commits = own.stdout.trim().split('\n').filter(Boolean);
    if (commits.length > 40) complete = false;
    for (const row of commits.slice(0, 40)) {
      const [sha, at, subject] = row.split('\0');
      if (!activityAt) activityAt = new Date(at).toISOString();
      evidence.push({
        id: `commit:${input.repositoryId}:${sha}`,
        kind: 'commit',
        text: subject,
        sha,
        repository: input.repositoryId,
      });
    }
    let shas = commits.slice(0, 40).map((row) => row.split('\0')[0]);
    if (commits.length > 40) {
      const history = await git.run(
        ['rev-list', '--first-parent', '--no-merges', '--max-count=2001', `${base}..${head}`],
        true,
        { maxBytes: 128 * 1024 },
      );
      const all = history.stdout.trim().split('\n').filter(Boolean);
      if (all.length > 2000) coverageComplete = false;
      shas = all.slice(0, 2000);
    }
    const { paths: ownPaths, complete: pathsComplete } = await changedPaths(git, shas);
    coverageComplete &&= pathsComplete;
    const working = coverage.dirty
      ? await git.run(['diff', '--no-ext-diff', '--no-textconv', '--unified=2', 'HEAD', '--'], true, {
          maxBytes: 16384,
          truncate: true,
        })
      : null;
    if (working?.stdout)
      evidence.push({
        id: `diff:${input.repositoryId}:${hash(working.stdout)}`,
        kind: 'diff',
        text: working.stdout,
        repository: input.repositoryId,
        working: true,
      });
    if (working?.truncated) complete = false;
    const dirtyRevisions = [];
    const inspected = await mapBounded(status.slice(0, 80), 4, async ([code, name]) => ({
      code,
      name,
      file: await materialFile(git.path, name.split('\0')[0], git.signal, git.deadline),
    }));
    for (const { code, name, file } of inspected) {
      dirtyRevisions.push([code, name, file.revision]);
      complete &&= file.complete;
      if (file.mtime !== undefined && new Date(file.mtime).toISOString() > activityAt)
        activityAt = new Date(file.mtime).toISOString();
    }
    if (status.length > 80) complete = false;
    const committedFingerprint = hash(stable([base, commits.map((row) => row.split('\0')[0]), [...ownPaths].sort()]));
    sourceFingerprint = input.committedOnly || input.retainedHead
      ? committedFingerprint
      : hash(stable([base, head, working?.stdout, dirtyRevisions]));
    const net = await netChanges(git, base, head, ownPaths);
    const { changes } = net;
    coverageComplete &&= net.complete;
    if (changes.length) {
      const patch = await git.run(
        [
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--unified=2',
          base,
          head,
          '--',
          ...changes.slice(0, 12).map((c) => c.path),
        ],
        true,
        { maxBytes: 12000, truncate: true },
      );
      if (patch.truncated || changes.length > 12) complete = false;
      if (patch.stdout)
        evidence.push({
          id: `diff:${input.repositoryId}:${hash(patch.stdout)}`,
          kind: 'diff',
          text: patch.stdout,
          repository: input.repositoryId,
        });
    }
    if (!changes.length) {
      coverage.committedState = ownPaths.size || !coverageComplete ? 'unknown' : 'discussion';
      coverage.state = coverage.dirty ? 'pending' : coverage.committedState;
      coverage.coverageComplete = !ownPaths.size && coverageComplete;
      if (ownPaths.size) coverage.reason = '提交已无净改动，不能据此确认已上线';
      return { coverage, evidence, fingerprint: sourceFingerprint, committedFingerprint, activityAt, complete };
    }
    if (!coverage.productionRef) throw Error('请配置生产分支');
    if (input.retainedHead && !retainedProductionRef(coverage.productionRef)) throw Error('请指定独立的生产分支');
    coverage.productionSha = defaultProduction || (await git.commit(coverage.productionRef));
    const publication = await publishedRequirement(git, {
      base,
      head,
      production: coverage.productionSha,
      paths: [...ownPaths],
      changes,
      complete: coverageComplete,
    });
    if (publication && !publication.review) {
      const rollback = publication.rollbackPaths;
      coverage.publication = { basis: rollback.length ? 'rollback' : publication.basis, rollbackPaths: rollback };
      coverage.covered = Math.max(0, changes.length - rollback.length);
      coverage.pending = rollback.length + (coverage.dirty ? 1 : 0);
      coverage.uncertain = 0;
      coverage.coverageComplete = true;
      coverage.committedState = rollback.length ? 'pending' : 'deployed';
      coverage.state = coverage.pending ? (coverage.covered ? 'partial' : 'pending') : 'deployed';
      coverage.reason = rollback.length
        ? '生产中存在回退证据：' + rollback.slice(0, 3).join('、')
        : publication.basis === 'source-integrated'
          ? '需求源码已合入，生产使用更新的构建产物'
          : publication.basis === 'identical-tree'
            ? '生产树与工作区提交一致'
            : '工作区提交已合入生产分支';
      return { coverage, evidence, fingerprint: sourceFingerprint, committedFingerprint, activityAt, complete };
    }
    await compareContent(git, coverage, base, head, coverage.productionSha, changes, coverageComplete);
    return { coverage, evidence, fingerprint: sourceFingerprint, committedFingerprint, activityAt, complete };
  } catch (error) {
    if (git.signal?.aborted) throw error;
    coverage.reason = error instanceof Error ? error.message : '生产证据不可用';
    coverage.coverageComplete = false;
    coverage.committedState =
      coverage.productionSha && coverage.pending - (coverage.dirty ? 1 : 0) > 0 ? 'pending' : 'unknown';
    if (!coverage.productionSha) {
      coverage.referenceUnavailable = true;
      coverage.state = 'unknown';
    } else coverage.state = coverage.pending ? (coverage.covered ? 'partial' : 'pending') : 'unknown';
    return {
      coverage,
      evidence,
      fingerprint: sourceFingerprint || hash(stable([coverage.head, coverage.baseSha, evidence, coverage.reason])),
      activityAt,
      complete: false,
    };
  }
}

export async function workspaceMaterials(
  observation: Observation,
  params: Json,
  signal?: AbortSignal,
): Promise<WorkspaceMaterial> {
  const id = String(params.workspaceId || '');
  const retained = params.retained ? await retainedScope(observation, id, params.retained, signal) : undefined;
  if (retained?.snapshotOnly) throw Error('organizer_source_changed');
  const { workspace, paths } = retained || await repositoryScope(observation, id, signal, false);
  if (workspace.state === 'removed' && !retained) throw Error('organizer_source_changed');
  const instance = workspaceInstanceKey(workspace);
  if (params.instance && params.instance !== instance) throw Error('workspace_instance_changed');
  const evidence: OrganizerEvidence[] = [],
    repositories: RepositoryCoverage[] = [],
    fingerprints: string[] = [];
  let activityAt = workspace.createdAt || '',
    complete = true;
  const brief = String(workspace.taskBrief || workspace.description || '');
  if (brief)
    evidence.push({
      id: 'goal:' + instance,
      kind: 'goal',
      text: (workspace.taskKind ? '类型：' + workspace.taskKind + '\n' : '') + brief,
    });
  const results = await mapBounded(paths, 4, async (path, index) => {
    checkReadActive(signal);
    const repo = workspace.repositories[index];
    const ref = productionBranch(observation, repo, params.productionBranches || {});
    if (retained) {
      const git = new Git(path, observation.workspaces.config.gitTimeout, Date.now() + 20_000, signal);
      return withBackgroundGit(() => inspectRepository(git, {
        repositoryId: repo.id, repoPath: repo.repoPath || repo.id, baseSha: repo.baseSha,
        productionRef: ref, committedOnly: true, retainedHead: repo.retainedHead,
      }));
    }
    await observation.scheduler.track(workspace.id, path);
    checkReadActive(signal);
    return observation.production.read({ workspace, path, repo }, ref, signal, params.committedOnly === true);
  });
  for (const [index, repo] of workspace.repositories.entries()) {
    const result = results[index];
    result.coverage.sourcePath = repo.sourcePath;
    repositories.push(result.coverage);
    evidence.push(...result.evidence);
    fingerprints.push(result.fingerprint);
    if (Date.parse(result.activityAt) > (Date.parse(activityAt) || 0)) activityAt = result.activityAt;
    complete &&= result.complete;
  }
  evidence.push({
    id: 'hint:' + instance,
    kind: 'hint',
    text: '工作区名称（仅作为弱线索）：' + (workspace.displayName || workspace.id),
  });
  const usage = readWorkspaceUsage(workspace.usage),
    contribution = await withBackgroundGit(() =>
      observation.workspaces.workflow.contribution(workspace, evidence, signal),
    ),
    scopeKey = await observation.workspaces.workflow.scopeKey(workspace);
  if (contribution && !complete) contribution.issues.push('载体提交材料未完整覆盖');
  return {
    workspaceId: workspace.id,
    instance,
    name: workspace.displayName || workspace.id,
    createdAt: workspace.createdAt || '',
    activityAt,
    ...(usage ? { usage, contribution } : {}),
    scopeKey,
    ...(workspace.creator?.agentId ? { creatorAgentId: workspace.creator.agentId } : {}),
    taskBrief: brief,
    taskKind: workspace.taskKind,
    evidence,
    repositories,
    fingerprint: hash(
      stable(
        usage
          ? [brief, workspace.taskKind, fingerprints, usage, contribution]
          : [brief, workspace.taskKind, fingerprints],
      ),
    ),
    ...(results.every((r) => r.committedFingerprint)
      ? { committedFingerprint: hash(stable(results.map((r) => r.committedFingerprint))) }
      : {}),
    state: aggregateRepositoryCoverage(repositories),
    complete,
  };
}
