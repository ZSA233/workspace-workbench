import { useCallback, useEffect, useRef, useState } from 'react';
import { useRpc } from '@getpaseo/plugin/client';
import { useQuery } from '@tanstack/react-query';
import { ioActivityRpc } from '../../shared/io-rpc';
import type { IoSettings, IoSnapshot } from '../../shared/io-activity';
import { useRefreshOnForeground } from '../foreground-refresh';
export function useIoActivity(projectConfig: string, enabled: boolean, refreshNonce: number) {
    const rpc = useRpc(ioActivityRpc), call = useRef(rpc);
    call.current = rpc;
    const [scope, setScope] = useState<'project' | 'host'>('project'), [minutes, setMinutes] = useState(15);
    const query = useQuery({ queryKey: ['workbench-io', projectConfig, scope, minutes], queryFn: async () => await call.current({ projectConfig, scope, minutes, action: 'snapshot' }) as IoSnapshot, enabled, retry: false, refetchInterval: false, refetchOnWindowFocus: false, staleTime: 0 });
    const refresh = useCallback(() => { void query.refetch({ cancelRefetch: false }); }, [query.refetch]);
    useRefreshOnForeground(enabled, refresh);
    const previous = useRef(refreshNonce);
    useEffect(() => { if (previous.current !== refreshNonce && enabled)
        refresh(); previous.current = refreshNonce; }, [refreshNonce, enabled, refresh]);
    const save = useCallback(async (settings: IoSettings) => { await call.current({ projectConfig, scope, minutes, action: 'settings', settings }); await query.refetch({ cancelRefetch: false }); }, [projectConfig, scope, minutes, query.refetch]);
    const exportRecords = useCallback(async () => await call.current({ projectConfig, scope, minutes, action: 'export' }) as {
        name: string;
        text: string;
    }, [projectConfig, scope, minutes]);
    return { data: query.data, loading: query.isFetching, error: (query.error as Error | null)?.message || '', scope, setScope, minutes, setMinutes, refresh, save, exportRecords };
}
