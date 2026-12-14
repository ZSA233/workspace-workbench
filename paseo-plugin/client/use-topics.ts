import { useCallback, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRpc } from '@getpaseo/plugin/client';
import { communicationsConnectionRpc, extensionsRpc, type ServiceConnection } from '../shared/extensions.ts';
import { archiveTopicsRpc, archiveTopicsDeliveryRpc, type ArchiveDirectory, type TopicAction } from '../shared/extensions/project-communications/topics.ts';
import { retryPaseoRead, paseoReadRetryDelay } from './paseo-connection-errors';
import { useTopicRecovery } from './use-topic-recovery';

export function useTopics(projectConfig: string, foreground: boolean, visible: boolean, hostId?: string, connectionVisible = false) {
  const extensionRpc = useRpc(extensionsRpc), connectionRpc = useRpc(communicationsConnectionRpc);
  const rpc = useRpc(archiveTopicsRpc), deliveryRpc = useRpc(archiveTopicsDeliveryRpc), cache = useQueryClient();
  const [failure, setFailure] = useState<{ scope: string; message: string }>(), [changing, setChanging] = useState(false);
  const extension = useQuery({ queryKey: ['workbench-extensions', projectConfig, 'project-communications'],
    queryFn: () => extensionRpc({ projectConfig, extensionId: 'project-communications', action: 'status' }),
    enabled: foreground, retry: retryPaseoRead, retryDelay: paseoReadRetryDelay, refetchInterval: foreground && visible ? 20000 : false, refetchOnWindowFocus: false });
  const connection = useQuery({ queryKey: ['communications-connection', projectConfig], queryFn: () => connectionRpc({ projectConfig, extensionId: 'project-communications', action: 'read' }),
    enabled: foreground && (visible || connectionVisible), retry: retryPaseoRead, retryDelay: paseoReadRetryDelay, refetchOnWindowFocus: false });
  const enabled = extension.data?.enabled === true, revision = connection.data?.revision || 0;
  const connectionReady = revision > 0 && Boolean(connection.data?.hasToken) && !connection.isError && !extension.isError;
  // Older cached projections cannot provide explicit quote/forward selections.
  // Saved copies and accepted receipts retain their original protocol.
  const scopeKey = projectConfig + ':' + revision + ':material-parts-v1', current = useRef(scopeKey); current.current = scopeKey;
  const call = useCallback(async <T = unknown,>(request: TopicAction): Promise<T> => {
    if (revision <= 0) throw Error('project_connection_not_ready');
    const captured = scopeKey;
    // These reads expose their own query state. A late response from an inactive
    // source must not overwrite the shared status of the currently visible one.
    const queryOwned = request.action.startsWith('issues.') || request.action.startsWith('requirements.') || request.action.startsWith('resources.')
      || ['list', 'read', 'directory', 'context', 'asset', 'targets', 'models', 'group.messages', 'group.context'].includes(request.action)
      || request.action === 'preferences' && !request.value;
    try {
      const endpoint = ['targets', 'models', 'preview', 'send', 'receipt'].includes(request.action) ? deliveryRpc : rpc;
      const route = { projectConfig, extensionId: 'project-communications' as const, connectionRevision: revision };
      const allowStatusWait = ['issues.transitions','issues.transition','resources.receipt','requirements.save','requirements.update','requirements.operation',
        'requirements.list','requirements.read','requirements.asset','requirements.noticeOptions','requirements.previewNotice','requirements.notify'].includes(request.action);
      let result = await endpoint({ ...route, request, ...(allowStatusWait ? { allowStatusWait } : {}) });
      while (allowStatusWait && result && typeof result === 'object' && 'statusWaitTicket' in result && typeof result.statusWaitTicket === 'string') {
        if (current.current !== captured) throw Error('project_connection_changed');
        result = await rpc({ ...route, request: { action:'resources.wait', ticket:result.statusWaitTicket } });
      }
      if (current.current !== captured) throw Error('project_connection_changed');
      if (!queryOwned) setFailure(undefined);
      return result as T;
    } catch (error) {
      if (!queryOwned && current.current === captured) setFailure({ scope: captured, message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }, [projectConfig, revision, scopeKey, rpc, deliveryRpc, cache]);
  const directory = useQuery({ queryKey: ['archive-directory', scopeKey],
    queryFn: () => call<ArchiveDirectory>({ action: 'directory' }), enabled: foreground && visible && connectionReady,
    retry: retryPaseoRead, retryDelay: paseoReadRetryDelay, staleTime: 60000, refetchOnWindowFocus: false });
  useTopicRecovery(projectConfig, scopeKey, foreground && visible, hostId, extension.dataUpdatedAt);
  const setEnabled = async (value: boolean) => {
    setChanging(true);
    try { await extensionRpc({ projectConfig, extensionId: 'project-communications', action: value ? 'enable' : 'disable' }); await extension.refetch(); }
    finally { setChanging(false); }
  };
  const updateConnection = async (config: ServiceConnection, expectedRevision: number, token?: string) => {
    await connectionRpc({ projectConfig, extensionId: 'project-communications', action: 'configure', connection: config, revision: expectedRevision, ...(token === undefined ? {} : { token }) });
    await connection.refetch(); await extension.refetch();
  };
  const refresh = useCallback(async () => {
    const captured = scopeKey;
    // A failed initial connection read disables all archive queries. Invalidating
    // only those queries cannot recover it, even after the WebSocket reconnects.
    const [nextConnection, nextExtension] = await Promise.all([
      connection.refetch({ cancelRefetch: false }), extension.refetch({ cancelRefetch: false }),
    ]);
    // A new connection scope loads its own queries; never refresh the old scope.
    if (current.current !== captured || nextConnection.isError || nextExtension.isError) return;
    setFailure(undefined);
    await Promise.all([
      cache.invalidateQueries({ queryKey: ['archive-topics', scopeKey] }),
      cache.invalidateQueries({ queryKey: ['archive-topic', scopeKey] }),
      cache.invalidateQueries({ queryKey: ['archive-context', scopeKey] }),
      cache.invalidateQueries({ queryKey: ['archive-directory', scopeKey] }),
      cache.invalidateQueries({ queryKey: ['archive-topic-session-preferences', scopeKey] }),
      cache.invalidateQueries({ queryKey: ['archive-group-chat', scopeKey] }),
      cache.invalidateQueries({ queryKey: ['archive-issues-status', scopeKey] }),
      cache.invalidateQueries({ queryKey: ['archive-issues', scopeKey] }),
      cache.invalidateQueries({ queryKey: ['archive-issue', scopeKey] }),
      cache.invalidateQueries({ queryKey: ['issue-transitions', scopeKey] }),
      cache.invalidateQueries({ queryKey: ['resource-pending', scopeKey] }),
      cache.invalidateQueries({ queryKey: ['requirements-accounts', scopeKey] }),
      cache.invalidateQueries({ queryKey: ['requirements-sources', scopeKey] }),
      cache.invalidateQueries({ queryKey: ['requirements-list', scopeKey] }),
      cache.invalidateQueries({ queryKey: ['requirements-operations', scopeKey] }),
      cache.invalidateQueries({ queryKey: ['requirements-detail', scopeKey] }),
    ]);
  }, [cache, scopeKey, connection.refetch, extension.refetch]);
  return { projectConfig, scopeKey, enabled, changing, setEnabled, call, refresh, connection: connection.data, updateConnection,
    checkConnection: () => connectionRpc({ projectConfig, extensionId: 'project-communications', action: 'check' }),
    directory: directory.data, active: foreground && visible && connectionReady, loading: directory.isLoading,
    refreshing: connection.isFetching || extension.isFetching,
    state: extension.data, unread: 0,
    error: connection.error?.message || extension.error?.message || (failure?.scope === scopeKey ? failure.message : directory.error?.message || extension.data?.error || ''),
    clearError: () => setFailure(undefined),
  };
}
export type TopicsClient = ReturnType<typeof useTopics>;
