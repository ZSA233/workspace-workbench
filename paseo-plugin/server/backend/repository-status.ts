import { Git } from './git.ts';
import type { ObservationCache } from './cache.ts';
import type { ObservationScheduler } from './observation-scheduler.ts';
import { hash, WorkbenchError } from './storage.ts';
import { awaitSharedRead, checkReadActive } from './read-cancellation.ts';

export type RawStatus = { rows: Array<[string, string]>; version: string; observedAt: string };
/** Original XY records shared by the Git view and file decorations, within the existing cache budget. */
export class RepositoryStatus {
  private producers = new Set<AbortController>();
  private closed = false;
  private generations = new Map<string, number>();
  private readings = new Map<string, Promise<RawStatus>>();
  private serial = 0;
  readonly cache: ObservationCache;
  readonly scheduler: ObservationScheduler;
  readonly timeout: number;
  readonly clock: () => number;
  constructor(cache: ObservationCache, scheduler: ObservationScheduler, timeout: number, clock = Date.now) {
    this.cache = cache;
    this.scheduler = scheduler;
    this.timeout = timeout;
    this.clock = clock;
  }
  version(workspaceId: string, path: string, instance = '') {
    return `${this.scheduler.statusToken(path)}:${this.scheduler.sourceChange(path)}:${this.cache.workspaceEpoch(workspaceId)}:${hash(instance)}:${this.generations.get(path) || 0}`;
  }
  recent(workspaceId: string, path: string, gitlinkRoot: boolean, instance: string): RawStatus | undefined {
    const identity = hash(instance);
    const version = this.version(workspaceId, path, instance);
    const cached = this.cache.peek(`raw-status:v1:${hash(path)}:${gitlinkRoot}:${identity}`, version);
    if (!cached || cached.version !== version) return;
    const age = this.clock() - Date.parse(cached.observedAt);
    if (age >= 0 && age < 1500) return { rows: cached.rows, version, observedAt: cached.observedAt };
  }
  /** One user demand owns a fresh status; sibling consumers join it. No expiry timer. */
  async refresh(
    workspaceId: string,
    path: string,
    gitlinkRoot = false,
    instance = '',
    signal?: AbortSignal,
    force = false,
  ): Promise<RawStatus> {
    checkReadActive(signal);
    if (this.closed) throw new WorkbenchError('observer_closed', 'Git status reader is closed');
    const key = `${path}:${gitlinkRoot}:${hash(instance)}`;
    const recent = !force && this.recent(workspaceId, path, gitlinkRoot, instance);
    if (recent) return recent;
    const version = this.version(workspaceId, path, instance);
    const reading = this.readings.get(`${key}:${version}`);
    if (reading) return awaitSharedRead(() => reading, signal);
    this.generations.delete(path);
    this.generations.set(path, ++this.serial);
    while (this.generations.size > 1000) this.generations.delete(this.generations.keys().next().value!);
    // read() registers this generation before yielding. Refresh and ordinary
    // consumers share the same flight, scoped to the same source version.
    return this.read(workspaceId, path, gitlinkRoot, instance, signal);
  }
  /** Publishing a newly observed source token must not run status a second time. */
  adopt(workspaceId: string, path: string, status: RawStatus, gitlinkRoot = false, instance = '') {
    // Preserve the observation clock. An open panel can publish a cached
    // status repeatedly, but cannot renew its freshness indefinitely.
    const { rows, observedAt } = status;
    const version = this.version(workspaceId, path, instance);
    // The initial read already published unchanged generations. Rewriting
    // their rows would serialize the full status and notify every subscriber.
    if (status.version === version) return;
    this.cache.publish(
      `raw-status:v1:${hash(path)}:${gitlinkRoot}:${hash(instance)}`,
      version,
      { rows, version, observedAt, observation: { state: 'ready' } },
      { workspaceId, repoPath: path },
    );
  }
  async read(
    workspaceId: string,
    path: string,
    gitlinkRoot = false,
    instance = '',
    signal?: AbortSignal,
  ): Promise<RawStatus> {
    checkReadActive(signal);
    if (this.closed) throw new WorkbenchError('observer_closed', 'Git status reader is closed');
    const key = `${path}:${gitlinkRoot}:${hash(instance)}:${this.version(workspaceId, path, instance)}`;
    let flight = this.readings.get(key);
    if (!flight) {
      flight = this.load(workspaceId, path, gitlinkRoot, instance).finally(() => {
        if (this.readings.get(key) === flight) this.readings.delete(key);
      });
      this.readings.set(key, flight);
    }
    return awaitSharedRead(() => flight!, signal);
  }
  private async load(workspaceId: string, path: string, gitlinkRoot: boolean, instance: string): Promise<RawStatus> {
    const version = this.version(workspaceId, path, instance);
    const epoch = this.cache.workspaceEpoch(workspaceId);
    const change = this.scheduler.sourceChange(path);
    const value = await this.cache.read(
      `raw-status:v1:${hash(path)}:${gitlinkRoot}:${hash(instance)}`,
      version,
      async () => {
        if (this.closed) throw new WorkbenchError('observer_closed', 'Git status reader is closed');
        const abort = new AbortController();
        this.producers.add(abort);
        const timer = setTimeout(() => abort.abort(), Math.min(30_000, this.timeout));
        timer.unref();
        try {
          const git = new Git(path, this.timeout, Date.now() + Math.min(30_000, this.timeout), abort.signal);
          if ((await git.root()) !== path)
            throw new WorkbenchError('repository_root_mismatch', 'Expected the registered Git worktree root');
          const rows = await git.status(gitlinkRoot);
          if (change !== this.scheduler.sourceChange(path) || epoch !== this.cache.workspaceEpoch(workspaceId))
            throw new WorkbenchError('observation_superseded', 'Repository changed during status');
          return { rows, version, observedAt: new Date(this.clock()).toISOString(), observation: { state: 'ready' } };
        } finally {
          clearTimeout(timer);
          this.producers.delete(abort);
        }
      },
      true,
      true,
      { workspaceId, repoPath: path },
    );
    if (value.version !== version)
      throw new WorkbenchError('observation_superseded', 'An older Git status read finished after invalidation');
    return { rows: value.rows, version: value.version, observedAt: value.observedAt };
  }
  close() {
    this.closed = true;
    for (const abort of this.producers) abort.abort();
  }
}
