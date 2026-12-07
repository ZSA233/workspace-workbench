import type { Query, QueryClient } from '@tanstack/react-query';
import { isPaseoConnectionError } from './paseo-connection-errors.ts';

const scopedReads = new Set([
  'archive-topics', 'archive-topic', 'archive-context', 'archive-directory', 'archive-group-chat',
  'archive-topic-session-preferences', 'archive-targets', 'archive-topic-models',
  'archive-issues-status', 'archive-issues', 'archive-issue',
  'archive-image', 'archive-video', 'archive-issue-image', 'archive-issue-video',
  'requirements-sources', 'requirements-list', 'requirements-operations', 'requirements-detail', 'requirements-history',
]);

/** Restore failed visible reads, never a delivery, preference write or reconciliation. */
export async function recoverTopicReads(cache: QueryClient, project: string, scope: string, current: () => boolean): Promise<void> {
  const metadata = (query: Query) => query.queryKey[1] === project && (query.queryKey[0] === 'communications-connection'
    || query.queryKey[0] === 'workbench-extensions' && query.queryKey[2] === 'project-communications');
  const refetch = (matches: (query: Query) => boolean) => cache.refetchQueries({ type: 'active',
    predicate: query => matches(query) && query.state.fetchStatus === 'idle' && isPaseoConnectionError(query.state.error),
  }, { cancelRefetch: false });
  if (!current()) return;
  await refetch(metadata);
  if (!current() || cache.getQueryCache().findAll({ predicate: metadata }).some(query => query.state.status === 'error')) return;
  await refetch(query => query.queryKey[1] === scope && scopedReads.has(String(query.queryKey[0])));
}
