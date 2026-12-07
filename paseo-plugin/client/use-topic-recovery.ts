import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import * as Paseo from '@getpaseo/plugin/client';
import { recoverTopicReads } from './topic-read-recovery';

const emptyHosts: readonly Paseo.PluginHostSummary[] = [];
// Older native clients omit this optional loader hook. Their existing extension
// status refresh is also a recovery signal; no extra polling or socket is needed.
const useHosts = typeof Paseo.useHosts === 'function' ? Paseo.useHosts : () => emptyHosts;

export function useTopicRecovery(project: string, scope: string, active: boolean, hostId: string | undefined, heartbeat: number) {
  const cache = useQueryClient(), hosts = useHosts();
  const status = hosts.find(host => host.serverId === hostId)?.status;
  const current = useRef({ scope, active }); current.current = { scope, active };
  useEffect(() => {
    if (!active || status && status !== 'online') return;
    let live = true;
    void recoverTopicReads(cache, project, scope, () => live && current.current.active && current.current.scope === scope).catch(() => {});
    return () => { live = false; };
  }, [cache, project, scope, active, status, heartbeat]);
}
