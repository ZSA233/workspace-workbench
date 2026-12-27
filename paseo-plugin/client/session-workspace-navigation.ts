import type { QueryClient } from '@tanstack/react-query';
import type { ObserverResponse } from '../shared/observer.ts';
import type { ListResult } from './model.ts';
import { displayedObservation } from './observation-content.ts';
import { selectableInstance } from './session-workspace-order.ts';

/** Join the selector's read. A request already in flight may predate creation,
 * so allow one fresh read on a miss. Never follow a reused ID. */
export async function loadLinkedWorkspace(cache: QueryClient, project: string, id: string, key: string) {
  const queryKey = ['workspace-workbench', project, 'workspace-list'];
  const lookup = () => {
    const response = displayedObservation(cache.getQueryData<ObserverResponse>(queryKey));
    return (response?.result as ListResult | undefined)?.workspaces?.find(w => w.id === id);
  };
  const filter = { queryKey, exact: true, type: 'active' } as const;
  const joined = cache.isFetching(filter) > 0;
  const refresh = () => cache.refetchQueries(filter, { cancelRefetch: false, throwOnError: true });
  const current = lookup();
  if (current) return selectableInstance(current, key);
  await refresh();
  const row = lookup();
  if (row || !joined) return selectableInstance(row, key);
  await refresh();
  return selectableInstance(lookup(), key);
}
