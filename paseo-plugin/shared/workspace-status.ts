/** Explicit picker checks only. The roster and idle panels never start one. */
export const WORKSPACE_STATUS_BATCH = 6;
export const WORKSPACE_STATUS_PROTOCOL = 1;

export type WorkspaceStatusTarget = {
  workspaceId: string;
  activityScope: string;
};

export type WorkspaceStatusResult = WorkspaceStatusTarget & {
  dirty: boolean | null;
  unpushed: boolean | null;
  /** At least one checkout has no usable upstream. This is not a clean push. */
  upstreamUnavailable: boolean;
  incomplete: boolean;
};
