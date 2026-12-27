import { useEffect, useRef, useState } from 'react';
import { useRpc } from '@getpaseo/plugin/client';
import { observerQuery } from '../shared/observer';
import type { TestObservation, TestObservationMode } from '../shared/test-observation';
import { useRefreshOnForeground } from './foreground-refresh';

type Input = {
  project: string; workspace: string; instance?: string; active: boolean;
  mode: TestObservationMode; refresh: number; viewing: boolean;
};

/** An automatic entry belongs to one instance. Do not keep a positive result
 * across a switch, or unmount a report while the user inspects an error. */
export function useTestEntry({ project, workspace, instance, active, mode, refresh, viewing }: Input) {
  const query = useRpc(observerQuery);
  const latest = useRef(query);
  latest.current = query;
  const [focus, setFocus] = useState(0);
  const previous = useRef({ refresh, focus });
  const [result, setResult] = useState<{ key: string; ready: boolean; refresh: number }>();
  const key = JSON.stringify([project, workspace, instance]);
  const known = result?.key === key ? result : undefined;
  const probe = mode === 'auto' && active && !!instance && !!workspace && !(viewing && known?.ready);
  useRefreshOnForeground(probe, () => setFocus(n => n + 1));
  useEffect(() => {
    if (!probe) return;
    let current = true;
    const trigger = previous.current.refresh !== refresh ? 'manual' : previous.current.focus !== focus ? 'focus' : 'open';
    previous.current = { refresh, focus };
    void latest.current({ projectConfig: project, method: 'workspace.tests',
      params: { workspaceId: workspace, instanceKey: instance, discover: true },
      io: { source: 'workspace', trigger },
    }).then(response => {
      const data = response.result as TestObservation | undefined;
      if (!current) return;
      const ready = !!(response.ok && data?.workspaceId === workspace && data.instanceKey === instance && data.discovered);
      setResult({ key, ready, refresh });
    }).catch(() => {
      if (current) setResult({ key, ready: false, refresh });
    });
    return () => { current = false; };
  }, [probe, key, project, workspace, instance, refresh, focus]);
  if (mode !== 'auto') return mode === 'enabled';
  if (!instance || !workspace) return false;
  return known?.ready || (known?.refresh === refresh ? false : undefined);
}
