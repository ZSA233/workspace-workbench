import { dirname } from 'node:path';
import { emptyGitCounts, gitCountKey, type FileDecoration, type GitMark } from '../../shared/file-decorations.ts';

export type ChangeEvent = {
  to: string;
  from?: string;
  mark: GitMark;
  changes: NonNullable<FileDecoration['changes']>;
};
const pathKey = (path: string) => (process.platform === 'win32' ? path.toLowerCase() : path);

export function repositoryOwner<T extends { path: string }>(repositories: T[]) {
  const roots = new Map<string, T>();
  for (const repo of repositories) {
    const key = pathKey(repo.path);
    if (!roots.has(key)) roots.set(key, repo);
  }
  return (path: string): T | undefined => {
    for (let current = pathKey(path); ; ) {
      const owner = roots.get(current);
      if (owner) return owner;
      const parent = dirname(current);
      if (parent === current) return;
      current = parent;
    }
  };
}

/** Accumulate each merged porcelain event into just its visible ancestors.
 * Both sides of a rename can reach the same parent. The last event pointer
 * avoids a per-event set and counts that shared ancestor exactly once. */
export function decorationIndex(requested: Array<{ full: string; directory: boolean }>, events: Iterable<ChangeEvent>) {
  const direct = new Map<string, ChangeEvent[]>();
  const folders = new Map<string, { counts: ReturnType<typeof emptyGitCounts>; last?: ChangeEvent }>();
  for (const { full, directory } of requested) {
    direct.set(full, []);
    if (directory) folders.set(pathKey(full), { counts: emptyGitCounts() });
  }
  const visit = (path: string, event: ChangeEvent) => {
    for (let current = pathKey(path); ; ) {
      const folder = folders.get(current);
      if (folder) {
        if (folder.last === event) return;
        folder.last = event;
        folder.counts.total++;
        folder.counts[gitCountKey[event.mark]]++;
      }
      const parent = dirname(current);
      if (parent === current) return;
      current = parent;
    }
  };
  for (const event of events) {
    direct.get(event.to)?.push(event);
    if (!folders.size) continue;
    visit(event.to, event);
    if (event.mark === 'R' && event.from) visit(event.from, event);
  }
  return {
    direct: (path: string) => direct.get(path) || [],
    directory: (path: string) => folders.get(pathKey(path))!.counts,
  };
}
