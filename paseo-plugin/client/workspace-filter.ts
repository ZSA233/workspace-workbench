import type { WorkspaceStatusResult } from '../shared/workspace-status.ts';
import type { QueryClient } from '@tanstack/react-query';
import type { WorkbenchCopy } from '../shared/copy.ts';
import type { ObserverResponse } from '../shared/observer.ts';
import { createdInSession } from '../shared/workspace-creator.ts';
import { workspaceCurrentRefSummary } from '../shared/workspace-current-ref.ts';
import { workspaceInstanceKey } from '../shared/workspace-lineage.ts';
import {
  matchesWorkspaceFilter,
  matchesWorkspaceSearch,
  type DetailResult,
  type WorkspaceFilter,
  type WorkspaceSummary,
} from './model.ts';

/**
 * Roster reads intentionally skip Git. Use details for the same checkout only.
 * A positive observation is enough to include a row. An unknown repository
 * prevents an all-clean conclusion, even if its siblings are clean.
 */
export function workspaceWithSignals(
  row: WorkspaceSummary,
  detail?: DetailResult | null,
  detailUpdatedAt?: number,
): WorkspaceSummary {
  if (
    !detail?.workspace ||
    !Array.isArray(detail.repositories) ||
    row.state !== 'active' ||
    detail.workspace.state !== row.state ||
    row.id !== detail.workspace.id ||
    workspaceInstanceKey(row) !== workspaceInstanceKey(detail.workspace) ||
    (row.activityScope && detail.workspace.activityScope && row.activityScope !== detail.workspace.activityScope) ||
    row.repositoryCount !== detail.repositories.length ||
    detail.observationStale
  )
    return row;

  let changed = 0,
    currentRefsReady = true,
    currentRefRegistered = true,
    ahead = false,
    unknownChanges = false,
    unknownPush = false;
  for (const repo of detail.repositories) {
    if (repo.observationPending || repo.observationStale) {
      currentRefsReady = false;
      unknownChanges = unknownPush = true;
      continue;
    }
    if (!repo.registeredBranch || repo.registeredBranch !== repo.branch) currentRefRegistered = false;
    if (repo.dirty === true) changed++;
    else if (repo.dirty !== false) unknownChanges = true;
    if (repo.unpushed === true) ahead = true;
    else if (repo.unpushed !== false) unknownPush = true;
  }
  const summary = detail.workspace;
  const dirty = changed > 0 ? true : unknownChanges ? null : false;
  return {
    ...row,
    // Leaf observations can be newer than the roster or cached parent summary.
    ...workspaceCurrentRefSummary(currentRefsReady ? detail.repositories : []),
    detailUpdatedAt,
    currentRefRegistered: currentRefsReady && currentRefRegistered && detail.repositories.length > 0,
    dirty,
    dirtyRepositoryCount: dirty === null ? null : changed,
    unpushed: ahead ? true : unknownPush ? null : false,
    blockerCount: Math.max(row.blockerCount, summary.blockerCount),
    // A leaf refresh may already have resolved an earlier dirty/ahead flag.
    attentionReasons: [...new Set([...(row.attentionReasons ?? []), ...(summary.attentionReasons ?? [])])].filter(
      (reason) => reason !== 'dirty' && reason !== 'unpushed',
    ),
  };
}

// Keep the trigger, the row and its active filter consistent. Lifecycle
// warnings stay first, even for a checkout with multiple Git signals.
export function workspaceSignals(row: WorkspaceSummary, strings: WorkbenchCopy, filter: WorkspaceFilter = 'all') {
  const labels: string[] = [];
  if (row.state === 'removed') labels.push(strings.workspaceStateRemoved);
  else if (row.state === 'deletion_pending') labels.push(strings.workspaceStateDeletionPending);
  else if (row.state === 'create_failed') labels.push(strings.workspaceStateCreateFailed);
  else if (row.state && row.state !== 'active') labels.push(row.state);

  if (row.dirty) labels.push(strings.workspaceStatusDirty);
  if (row.unpushed) {
    if (filter === 'unpushed' && row.state === 'active') labels.unshift(strings.workspaceStatusUnpushed);
    else labels.push(strings.workspaceStatusUnpushed);
  }
  if (row.blockerCount > 0 || (!labels.length && row.attentionReasons?.length))
    labels.push(strings.workspaceStatusNeedsReview);
  return labels;
}

/** Snapshot previously visited checkouts on open. No subscriptions or Git work per row. */
export function cachedWorkspaceSignals(client: QueryClient, project: string, rows: WorkspaceSummary[]) {
  return rows.map((row) => {
    const cached = client.getQueryState<ObserverResponse>(['workspace-workbench', project, 'workspace-detail', row.id]);
    if (!cached?.data?.ok || cached.isInvalidated || cached.status !== 'success') return row;
    return workspaceWithSignals(row, cached.data.result as DetailResult, cached.dataUpdatedAt);
  });
}

export type CheckedStatus = WorkspaceStatusResult & { startedAt: number };

export function applyStatusCheck(row: WorkspaceSummary, result?: CheckedStatus): WorkspaceSummary {
  if (
    !result ||
    row.id !== result.workspaceId ||
    row.state !== 'active' ||
    !row.activityScope ||
    row.activityScope !== result.activityScope ||
    (row.detailUpdatedAt ?? 0) > result.startedAt
  )
    return row;
  return {
    ...row,
    dirty: result.dirty,
    // A single positive is sufficient for the filter, not a count of changed repositories.
    dirtyRepositoryCount: result.dirty === false ? 0 : result.dirty && row.repositoryCount === 1 ? 1 : null,
    unpushed: result.unpushed,
    upstreamUnavailable: result.upstreamUnavailable,
    attentionReasons: row.attentionReasons?.filter((reason) => reason !== 'dirty' && reason !== 'unpushed'),
  };
}

export function filterPending(row: WorkspaceSummary, filter: WorkspaceFilter) {
  if (filter === 'all' || filter === 'history' || matchesWorkspaceFilter(row, filter)) return false;
  if (filter === 'dirty') return row.dirty == null;
  const pushPending = row.unpushed == null && !row.upstreamUnavailable;
  return filter === 'unpushed' ? pushPending : row.dirty == null || pushPending;
}

// The check must include unknown rows that the current status filter cannot
// show yet. Never expand the user's creator or search selection.
export function workspaceCheckScope(scope: WorkspaceSummary[], filter: WorkspaceFilter, search: string) {
  if (filter === 'all' || filter === 'history') return undefined;
  const rows = search.trim() ? scope.filter((row) => matchesWorkspaceSearch(row, search)) : scope;
  const targets: WorkspaceSummary[] = [];
  let pending = 0,
    unavailable = 0;
  for (const row of rows) {
    if (row.state !== 'active') continue;
    if (row.activityScope) targets.push(row);
    if (filterPending(row, filter)) pending++;
    if (filter === 'unpushed' && row.upstreamUnavailable) unavailable++;
  }
  return { targets, pending, unavailable, total: rows.length };
}

/** Counts respect creator scope. Text search only narrows the visible results. */
export function workspaceCategories(
  active: WorkspaceSummary[],
  history: WorkspaceSummary[],
  category: WorkspaceFilter,
  creator: string | null,
) {
  const scope = creator ? active.filter((row) => createdInSession(row, creator)) : active;
  const past = creator ? history.filter((row) => createdInSession(row, creator)) : history;
  const counts = { all: scope.length, history: past.length, dirty: 0, unpushed: 0, attention: 0 };
  const pending = { all: 0, history: 0, dirty: 0, unpushed: 0, attention: 0 };
  for (const row of scope) {
    for (const key of ['dirty', 'unpushed', 'attention'] as const) {
      if (matchesWorkspaceFilter(row, key)) counts[key]++;
      else if (filterPending(row, key)) pending[key]++;
    }
  }
  const visible =
    category === 'history' ? past : category === 'all' ? scope : scope.filter((row) => matchesWorkspaceFilter(row, category));
  return { scope, visible, counts, pending, total: category === 'history' ? past.length : scope.length };
}
