import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { WORKSPACE_STATUS_BATCH, type WorkspaceStatusResult, type WorkspaceStatusTarget } from '../shared/workspace-status';
import type { ObserverResponse } from '../shared/observer';
import type { CheckedStatus } from './workspace-filter';
import type { WorkspaceSummary } from './model';

export type CheckWorkspaceStatus = (targets: WorkspaceStatusTarget[]) => Promise<ObserverResponse>;

type Progress = { completed: number; total: number; errors: number; running: boolean };

/** Keep results only while this project picker is in use. A scope change
 * stops admission and invalidates a response already on its way back. */
export function useWorkspaceChecks(open: boolean, read?: CheckWorkspaceStatus) {
  const [results, setResults] = useState<Map<string, CheckedStatus>>();
  const [progress, setProgress] = useState<Progress>();
  const run = useRef<object | null>(null);
  // Preserve a quick close/reopen without a timer or new reads. Backgrounded
  // panels release snapshots. New detail publications always take precedence.
  useLayoutEffect(() => {
    if (!open) return;
    const cutoff = Date.now() - 60_000;
    setResults((previous) => previous && new Map([...previous].filter(([, row]) => row.startedAt > cutoff)));
  }, [open]);
  const cancel = useCallback(() => {
    run.current = null;
    setProgress(undefined);
  }, []);
  const enabled = !!read;
  useLayoutEffect(() => {
    if (!enabled) {
      setResults(undefined);
      setProgress(undefined);
    }
    return () => {
      run.current = null;
    };
  }, [enabled]);

  async function verify(rows: WorkspaceSummary[]) {
    if (!open || !read || run.current) return;
    const targets = rows.flatMap((row) =>
      row.state === 'active' && row.activityScope ? [{ workspaceId: row.id, activityScope: row.activityScope }] : [],
    );
    const total = targets.length;
    if (!total) return;
    const owner = (run.current = {});
    let errors = 0;
    setProgress({ completed: 0, total, errors, running: true });
    for (let i = 0; i < total; i += WORKSPACE_STATUS_BATCH) {
      const batch = targets.slice(i, i + WORKSPACE_STATUS_BATCH);
      const startedAt = Date.now();
      const response = await read(batch).catch(() => undefined);
      if (run.current !== owner) return;
      const items = response?.ok ? (response.result as { items?: WorkspaceStatusResult[] })?.items : undefined;
      if (!Array.isArray(items)) {
        // A transport failure is not permission to send the rest of the queue.
        run.current = null;
        setProgress({ completed: i, total, errors: errors + batch.length, running: false });
        return;
      }
      const verified = batch.map(
        (target) =>
          items.find((item) => item.workspaceId === target.workspaceId && item.activityScope === target.activityScope) ?? {
            ...target,
            dirty: null,
            unpushed: null,
            upstreamUnavailable: false,
            incomplete: true,
          },
      );
      errors += verified.filter((item) => item.incomplete).length;
      setResults((previous) => {
        const next = new Map(previous);
        for (const row of verified) next.set(row.workspaceId, { ...row, startedAt });
        return next;
      });
      const completed = i + batch.length;
      setProgress({ completed, total, errors, running: completed < total });
    }
    run.current = null;
  }
  return { results, progress, verify, cancel };
}
