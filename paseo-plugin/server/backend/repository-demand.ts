import { workspaceInstanceKey } from '../../shared/workspace-lineage.ts';
import { mapBounded } from '../bounded-map.ts';
import { ioContext, ioReuse, withIo } from '../io/context.ts';
import { Git, withBackgroundGit } from './git.ts';
import type { Observation } from './observation.ts';
import { repositoryScope, workspaceFactsReader, type RepositoryScope } from './organizer-facts.ts';
import { awaitSharedRead, checkReadActive } from './read-cancellation.ts';
import { hash, stable, WorkbenchError, type Json } from './storage.ts';

type Options = { refs?: boolean; force?: boolean; branches?: Record<string, string> };
type Flight = { promise: Promise<Json>; abort: AbortController; consumers: number; io?: ReturnType<typeof ioContext> };
type RefRead = { at: number; value: Promise<string>; pending: boolean; intent: number };
const reuseMs = 1500;

function remember<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  if (map.size > 256) map.delete(map.keys().next().value!);
}

/** A real foreground/selection demand, shared with every consumer of that scope.
 * No timer, project warming, remote fetch or model call is owned here. */
export class RepositoryDemand {
  private flights = new Map<string, Flight>();
  // Ordinary demands return scheduler versions. Never keep a second copy of
  // the workspace, raw status or working paths after publishing to the scheduler.
  private recent = new Map<string, number>();
  private refs = new Map<string, RefRead>();
  private intent = 0;
  private abort = new AbortController();
  private observation: Observation;
  private clock: () => number;

  constructor(observation: Observation, clock = Date.now) {
    this.observation = observation;
    this.clock = clock;
  }

  async read(ids: string[], signal?: AbortSignal, refs = true, force = false) {
    const { issues } = await this.readSources(ids, signal, { refs, force });
    return {
      ...this.observation.scheduler.versions([...new Set(ids)]),
      observation: { state: issues.length ? 'partial' : 'ready', issues },
    };
  }

  /** Internal only. The caller builds public version tokens from these sources. */
  async readSources(ids: string[], signal?: AbortSignal, options: Options = {}) {
    const intent = ++this.intent;
    const issues: Json[] = [],
      facts: Record<string, Json> = {};
    const sources = new Map<string, RepositoryScope>();
    await mapBounded([...new Set(ids)], 2, async (id) => {
      checkReadActive(signal);
      try {
        await withIo(undefined, { workspace: id }, async () => {
          const scope = await repositoryScope(this.observation, id, signal);
          const fact = await this.workspace(scope, signal, options, intent);
          if (options.branches) {
            // Raw status and absolute Git paths are for internal publication only.
            facts[id] = {
              ...fact,
              repositories: fact.repositories.map(({ path, commonDir, headToken, rawStatus, ...row }: Json) => row),
            };
          } else sources.set(id, scope);
        });
      } catch (error) {
        checkReadActive(signal);
        const issue = { workspaceId: id, code: (error as { code?: string }).code || 'observation_unavailable' };
        issues.push(issue);
        if (options.branches) facts[id] = { ready: false, error: issue };
      }
    });
    return { facts, issues, sources };
  }

  private async workspace(scope: RepositoryScope, signal: AbortSignal | undefined, options: Options, intent: number) {
    const { workspace: w, paths } = scope;
    const { refs = true, force, branches } = options;
    const changes = paths.map((path) => this.observation.scheduler.sourceChange(path));
    const signature = hash(
      stable([
        workspaceInstanceKey(w),
        this.observation.cache.workspaceEpoch(w.id),
        w.repositories.map((r) => [r.id, r.worktreePath, r.sourcePath, r.baseSha]),
        w.usage,
        paths,
        changes,
      ]),
    );
    const key = signature + (branches ? ':facts:' + hash(stable(branches)) : ':' + refs);
    const stronger = !branches && !refs ? signature + ':true' : undefined;
    const active = this.flights.get(key) || (stronger && this.flights.get(stronger));
    if (active && !active.abort.signal.aborted) {
      ioReuse('git', 'repository demand', 'joined', active.io);
      return this.consume(active, signal);
    }
    // A verification boundary can join a live read but cannot take a previous
    // focus event's completed HEAD or production reference.
    if (!force && !branches) {
      const previous = this.recent.get(key) ?? (stronger ? this.recent.get(stronger) : undefined);
      if (previous !== undefined && this.clock() - previous < reuseMs) {
        ioReuse('git', 'repository demand', 'reused');
        return {};
      }
    }
    const abort = new AbortController(),
      onClose = () => abort.abort();
    this.abort.signal.addEventListener('abort', onClose, { once: true });
    if (this.abort.signal.aborted) abort.abort();
    const entry: Flight = {
      abort,
      consumers: 0,
      io: ioContext(),
      promise: this.observe(scope, abort.signal, options, intent, changes)
        .then((value) => {
          if (!branches) remember(this.recent, key, this.clock());
          return value;
        })
        .finally(() => {
          this.abort.signal.removeEventListener('abort', onClose);
          if (this.flights.get(key) === entry) this.flights.delete(key);
        }),
    };
    this.flights.set(key, entry);
    return this.consume(entry, signal);
  }

  private async consume(entry: Flight, signal?: AbortSignal) {
    entry.consumers++;
    try {
      return await awaitSharedRead(() => entry.promise, signal);
    } finally {
      if (--entry.consumers === 0) entry.abort.abort();
    }
  }

  private refToken(repo: Json, signal: AbortSignal, force: boolean, intent: number) {
    const { commonDir, path } = repo;
    let cached = this.refs.get(commonDir);
    if (!cached || (!cached.pending && (this.clock() - cached.at >= reuseMs || (force && cached.intent !== intent)))) {
      const timeout = this.observation.workspaces.config.gitTimeout;
      const value = withBackgroundGit(() =>
        new Git(path, timeout, Date.now() + timeout, this.abort.signal).text([
          'for-each-ref',
          '--format=%(refname)%00%(objectname)',
        ]),
      ).then(hash);
      const owned = { at: this.clock(), value, pending: true, intent };
      cached = owned;
      remember(this.refs, commonDir, owned);
      void value.then(
        () => {
          owned.pending = false;
        },
        () => {
          if (this.refs.get(commonDir) === owned) this.refs.delete(commonDir);
        },
      );
    }
    return awaitSharedRead(() => cached.value, signal);
  }

  private async observe(
    scope: RepositoryScope,
    signal: AbortSignal,
    options: Options,
    intent: number,
    changes: number[],
  ) {
    const { workspace: w } = scope;
    const { refs = true, force = false, branches = {} } = options;
    const o = this.observation,
      epoch = o.cache.workspaceEpoch(w.id),
      instance = workspaceInstanceKey(w);
    const fact = await workspaceFactsReader(o, branches, signal, force ? 'force' : true)(scope);
    const tokens: (string | undefined)[] = [];
    for (const r of fact.repositories) {
      if (r.error) throw Error(r.error);
      await o.scheduler.track(w.id, r.path);
      // Two existing branches can point at the same commit. Their shared ref
      // list is identical, but this checkout's symbolic HEAD has changed.
      // Reuse the metadata probe without invalidating the working tree proof.
      tokens.push(refs ? hash(stable([r.headToken, await this.refToken(r, signal, force, intent)])) : undefined);
    }
    // Validate the entire scope after the last asynchronous read. Publishing
    // one stale status under a newer event token would hide that edit.
    checkReadActive(signal);
    if (
      epoch !== o.cache.workspaceEpoch(w.id) ||
      scope.paths.some((path, i) => changes[i] !== o.scheduler.sourceChange(path))
    )
      throw new WorkbenchError('observation_superseded', 'Workspace changed during demand');
    for (const [index, r] of fact.repositories.entries()) {
      const { rows } = r.rawStatus;
      // Uninspected dirty paths cannot prove content is unchanged.
      const working = hash(stable([rows, r.working, rows.length > 80 ? this.clock() : null]));
      o.scheduler.sourceObserved(r.path, hash(stable([r.head, r.baseSha])), working, tokens[index]);
      o.status.adopt(w.id, r.path, r.rawStatus, w.repositories[index].role === 'gitlink-root', instance);
      r.statusVersion = o.status.version(w.id, r.path, instance);
    }
    return fact;
  }

  async close() {
    this.abort.abort();
    await Promise.allSettled([...this.flights.values()].map((f) => f.promise));
    this.recent.clear();
    this.refs.clear();
  }
}
