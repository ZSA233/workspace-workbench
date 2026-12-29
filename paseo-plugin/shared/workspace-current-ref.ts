export type WorkspaceCurrentRefState = 'uniform' | 'mixed' | 'unknown';

/** Only a complete set of matching, attached checkouts proves a common ref. */
export function workspaceCurrentRefSummary(repositories: readonly { branch?: unknown }[]): {
  currentRef: string | null;
  currentRefState: WorkspaceCurrentRefState;
} {
  if (!repositories.length) return { currentRef: null, currentRefState: 'unknown' };
  const first = repositories[0].branch;
  if (typeof first !== 'string' || !first || !repositories.every(repo => repo.branch === first))
    return { currentRef: null, currentRefState: 'mixed' };
  return { currentRef: first, currentRefState: 'uniform' };
}
