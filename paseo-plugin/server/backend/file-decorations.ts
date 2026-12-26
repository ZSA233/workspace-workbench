import { mapBounded } from '../bounded-map.ts';
import { decorationIndex, repositoryOwner, type ChangeEvent } from './file-decoration-index.ts';
import { lstat, realpath } from '../io/fs-promises.ts';
import { join, relative, isAbsolute, sep, dirname } from 'node:path';
import { directoryGitMark, gitMark, type FileDecoration, type FileDecorations } from '../../shared/file-decorations.ts';
import { FileRoots, type FileRoot } from './file-roots.ts';
import { RepositoryStatus } from './repository-status.ts';
import { checkReadActive } from './read-cancellation.ts';
import { Git } from './git.ts';
import { hash, issue, now, stable, WorkbenchError, type Json } from './storage.ts';
import { workspaceInstanceKey } from '../../shared/workspace-lineage.ts';

type Repo = { path: string; gitlinkRoot: boolean };
type Batch = { result: FileDecorations; superseded?: boolean };
const inside = (root: string, path: string) => {
  const part = relative(root, path);
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
};
const slash = (path: string) => path.split(sep).join('/');
const priority = ['!', 'D', 'R', 'C', 'T', 'M', 'A', 'U'];

/** Decorate requested paths only; ignored directories are never recursively enumerated. */
export class FileDecorationsService {
  readonly roots: FileRoots;
  readonly status: RepositoryStatus;
  constructor(roots: FileRoots, status: RepositoryStatus) {
    this.roots = roots;
    this.status = status;
  }
  async query(context: FileRoot, paths: string[], force = false, signal?: AbortSignal): Promise<FileDecorations> {
    if (Buffer.byteLength(JSON.stringify(paths)) > 60 * 1024)
      throw new WorkbenchError('file_request_invalid', 'Decoration path batch exceeds the request byte budget');
    paths = [...new Set(paths)];
    paths.forEach((path) => this.roots.parts(path));
    const id = String(context.workspace.id);
    const cache = this.status.cache;
    const epoch = cache.workspaceEpoch(id);
    const first = await this.readBatch(context, paths, force, signal);
    // Files asks once per visible path batch. A concurrent Git view can publish
    // a new version during check-ignore. Reuse that status once, with the same
    // Workspace identity, and leave further changes to the next user demand.
    if (!first.superseded || epoch !== cache.workspaceEpoch(id)) return first.result;
    const current = await this.roots.context(id, context.instance).catch(() => undefined);
    if (!current || epoch !== cache.workspaceEpoch(id)) return first.result;
    return (await this.readBatch(current, paths, false, signal)).result;
  }
  private async readBatch(context: FileRoot, paths: string[], force: boolean, signal?: AbortSignal): Promise<Batch> {
    checkReadActive(signal);
    const id = String(context.workspace.id),
      cache = this.status.cache;
    const instance = workspaceInstanceKey(context.workspace as Json & { id: string });
    const configured = await mapBounded(context.workspace.repositories || [], 8, async (record: Json) => {
      // A missing configured repository remains an unknown boundary.
      const original = String(record.worktreePath || record.sourcePath);
      const path = await realpath(original).catch(() => original);
      return { path, gitlinkRoot: record.role === 'gitlink-root' };
    });
    const repos: Repo[] = configured.filter((repo) => inside(context.root, repo.path));
    const metadata = this.roots.metadataFilter(context);
    const requested = await mapBounded(paths, 12, async (path) => {
      if (metadata(path))
        return { path, full: join(context.root, path), directory: false, metadata: true, valid: true };
      try {
        const full = await this.roots.path(context, path),
          stat = await lstat(full);
        return { path, full, directory: stat.isDirectory() && !stat.isSymbolicLink(), metadata: false, valid: true };
      } catch {
        return { path, full: join(context.root, path), directory: false, metadata: false, valid: false };
      }
    });
    // File display follows real checkouts, independently of the execution/review roster.
    // Probe only ancestors of safe requested paths, never walk an ignored directory.
    const directories = new Set<string>([context.root]);
    for (const p of requested)
      if (p.valid && !p.metadata) {
        let directory = p.directory ? p.full : dirname(p.full);
        while (inside(context.root, directory)) {
          if (directories.has(directory)) break;
          directories.add(directory);
          directory = dirname(directory);
        }
      }
    for (const repo of repos) directories.delete(repo.path);
    const discovered = await mapBounded([...directories], 8, async (directory) => {
      const marker = await lstat(join(directory, '.git')).catch((error: NodeJS.ErrnoException) => {
        if (['ENOENT', 'ENOTDIR'].includes(error.code || '')) return null;
        throw error;
      });
      if (marker?.isDirectory() || marker?.isFile()) return { path: directory, gitlinkRoot: true };
    });
    for (const repo of discovered) if (repo) repos.push(repo);
    repos.sort((a, b) => b.path.length - a.path.length);
    const owner = repositoryOwner(repos);
    const owners = new Map(requested.map((p) => [p.full, owner(p.full)]));
    const relevant = repos.filter((repo) =>
      requested.some((p) => !p.metadata && (owners.get(p.full) === repo || (p.directory && inside(p.full, repo.path)))),
    );
    // Track only requested repositories. Leave Git capacity for other consumers.
    const failures = new Map<string, unknown>();
    await mapBounded(relevant, 2, async (repo) => {
      checkReadActive(signal);
      await this.status.scheduler.track(id, repo.path);
      try {
        await this.status.refresh(id, repo.path, repo.gitlinkRoot, instance, signal, force);
      } catch (error) {
        checkReadActive(signal);
        failures.set(repo.path, error);
      }
    });
    const version = () =>
      stable([
        context.instance,
        cache.workspaceEpoch(id),
        relevant.map((repo) => [repo.path, this.status.version(id, repo.path, instance)]),
      ]);
    const fingerprint = version();
    const key = `file-decorations:v1:${hash(context.instance)}:${hash(stable(paths))}`;
    let partial: FileDecorations | undefined;
    try {
      if (failures.size && cache.retained(key)) throw failures.values().next().value;
      const value = await cache.read(
        key,
        fingerprint,
        async () => {
          const events = new Map<string, ChangeEvent>(),
            ignored = new Map<string, NonNullable<FileDecoration['ignored']>>(),
            failed = new Set<string>();
          const issues: FileDecorations['issues'] = [];
          // The global Git scheduler bounds subprocess concurrency; batches themselves stay small.
          for (const repo of relevant) {
            try {
              if (failures.has(repo.path)) throw failures.get(repo.path);
              const snapshot = await this.status.read(id, repo.path, repo.gitlinkRoot, instance);
              for (const [code, names] of snapshot.rows) {
                const mark = gitMark(code);
                if (!mark) continue;
                const [name, old] = names.split('\0'),
                  to = join(repo.path, name.replace(/\/$/, '')),
                  from = old ? join(repo.path, old) : undefined;
                const boundary = owner(to);
                if (!inside(context.root, to) || (boundary !== repo && !(boundary?.path === to && code !== '??')))
                  continue;
                if (metadata(slash(relative(context.root, to)))) continue;
                const eventKey = `${repo.path}\0${to}`,
                  existing = events.get(eventKey);
                const change = {
                  index: code[0],
                  worktree: code[1],
                  ...(from ? { from: slash(relative(context.root, from)) } : {}),
                };
                if (existing) {
                  existing.changes.push(change);
                  if (priority.indexOf(mark) < priority.indexOf(existing.mark)) existing.mark = mark;
                  if (from) existing.from = from;
                } else events.set(eventKey, { to, from, mark, changes: [change] });
              }
              const candidates = requested.filter(
                (p) => p.valid && !p.metadata && owners.get(p.full) === repo && p.full !== repo.path,
              );
              // -z requires --stdin. Prefix ./ to preserve literal names starting with pathspec
              // magic. No --no-index: tracked files must stay excluded from ignore results.
              let batch: string[] = [],
                bytes = 0;
              const flush = async () => {
                if (!batch.length) return;
                const result = await new Git(repo.path, this.status.timeout).run(
                  ['check-ignore', '-v', '-z', '--stdin'],
                  false,
                  { maxBytes: 4 * 1024 * 1024, input: batch.map((path) => './' + path + '\0').join('') },
                );
                if (![0, 1].includes(result.code))
                  throw new WorkbenchError('git_ignore_failed', 'Git ignore rules could not be checked');
                const values = result.stdout.split('\0');
                if (values.at(-1) === '') values.pop();
                if (values.length % 4)
                  throw new WorkbenchError('git_ignore_incomplete', 'Git returned incomplete ignore information');
                for (let i = 0; i < values.length; i += 4) {
                  const [source, line, pattern, name] = values.slice(i, i + 4);
                  // Verbose output also includes matching negations; these are explicitly unignored.
                  if (!pattern.startsWith('!'))
                    ignored.set(join(repo.path, name.replace(/\/$/, '')), { source, line: Number(line), pattern });
                }
                batch = [];
                bytes = 0;
              };
              for (const p of candidates) {
                const name = slash(relative(repo.path, p.full)),
                  size = Buffer.byteLength(name) + 1;
                if (bytes + size > 8000) await flush();
                batch.push(name);
                bytes += size;
              }
              await flush();
            } catch (error) {
              failed.add(repo.path);
              const failure = issue(error);
              issues.push({
                code: failure.code,
                message: failure.message,
                path: slash(relative(context.root, repo.path)),
              });
            }
          }
          const index = decorationIndex(requested, events.values());
          const entries: FileDecoration[] = requested.map((p) => {
            const repo = owners.get(p.full);
            const entry: FileDecoration = {
              path: p.path,
              state: p.valid ? 'ready' : 'unknown',
              ...(repo ? { repository: slash(relative(context.root, repo.path)) } : {}),
            };
            if (p.metadata) return entry;
            if (relevant.some((r) => failed.has(r.path) && (r === repo || (p.directory && inside(p.full, r.path)))))
              entry.state = 'unknown';
            const direct = index.direct(p.full);
            const strongest = direct.reduce<ChangeEvent | undefined>(
              (best, e) => (!best || priority.indexOf(e.mark) < priority.indexOf(best.mark) ? e : best),
              undefined,
            );
            if (strongest) {
              entry.mark = strongest.mark;
              entry.changes = direct.flatMap((e) => e.changes);
            }
            if (p.directory) {
              const counts = index.directory(p.full);
              entry.directory = counts;
              const mark = directoryGitMark(counts);
              if (mark) entry.mark = mark;
            }
            if (!entry.mark && ignored.has(p.full)) entry.ignored = ignored.get(p.full);
            return entry;
          });
          partial = {
            workspaceId: id,
            instance: context.instance,
            version: hash(fingerprint),
            observedAt: now(),
            freshness: issues.length ? 'unknown' : 'fresh',
            entries,
            issues,
          };
          // A failed refresh must not overwrite a complete, previously useful decoration snapshot.
          if (issues.length) throw new WorkbenchError('file_git_incomplete', 'Git status is pending an update', issues);
          if (fingerprint !== version()) {
            partial.freshness = 'unknown';
            partial.entries = paths.map((path) => ({ path, state: 'unknown' }));
            throw new WorkbenchError('file_git_superseded', 'Git state changed during decoration');
          }
          return { ...partial, observation: { state: 'ready' } };
        },
        true,
        // The tree keeps its current rows while awaiting this response. No
        // subscription will deliver a background cache replacement to it.
        true,
        { workspaceId: id },
        signal,
      );
      return { result: this.result(value) };
    } catch (error) {
      checkReadActive(signal);
      const failure = issue(error);
      const superseded =
        failure.code === 'file_git_superseded' ||
        failure.code === 'observation_superseded' ||
        (failure.code === 'file_git_incomplete' && partial?.issues.every((i) => i.code === 'observation_superseded'));
      const old = cache.retained(key);
      if (old) return { result: { ...this.result(old), freshness: 'stale' }, superseded };
      const result: FileDecorations = partial || {
        workspaceId: id,
        instance: context.instance,
        version: hash(fingerprint),
        observedAt: now(),
        freshness: 'unknown',
        entries: paths.map((path) => ({ path, state: 'unknown' })),
        issues: [{ code: failure.code, message: failure.message }],
      };
      return { result, superseded };
    }
  }
  private result(value: Json): FileDecorations {
    const freshness = value.observation?.state !== 'ready' ? 'stale' : value.cache?.refreshing ? 'refreshing' : 'fresh';
    return {
      workspaceId: value.workspaceId,
      instance: value.instance,
      version: value.version,
      observedAt: value.observedAt,
      entries: value.entries,
      issues: value.issues || [],
      freshness,
    };
  }
}
