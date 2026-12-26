import { OBSERVATION_POLICY } from '../../shared/observation-policy.ts';
import { randomUUID } from 'node:crypto';
import { constants } from '../io/fs.ts';
import { access } from '../io/fs-promises.ts';
import { resolve, join, relative, isAbsolute } from 'node:path';
import * as watcher from '@parcel/watcher';
import { Git, withBackgroundGit } from './git.ts';
import { canonicalAsync, WorkbenchError } from './storage.ts';
import {nativeWatcher} from './native-watcher.ts';

type Subscription = { unsubscribe(): Promise<void> };
type Watch = { users: Set<Repo>; promise: Promise<Subscription | null>; close?: () => void };
type Repo = {
  path: string; successfulAt?: string; sourceChange?: number; working: number; sourceWorking: number; refs: number; lease: number; verified: number;
  issue: string | null; retryAt: number; failures: number; ready?: Promise<void>; preparing?: boolean; sourceReady?: boolean;
  owners: Set<string>; watches: Set<string>; firstEvent: number; timer?: ReturnType<typeof setTimeout>;
  pendingWorking: boolean; pendingSource: boolean; pendingRefs: boolean; pendingActivity: boolean;
};
export type SchedulerOptions = {
  subscribe?: typeof watcher.subscribe; leaseMs?: number; reconcileMs?: number;
  degradedMs?: number; debounceMs?: number; maxWaitMs?: number; subscribeMs?: number; retentionMs?: number;
  internalPaths?: string[];
};
// Ignored directories can contain force-added files. Remove their parent
// prefixes in one pass instead of scanning all tracked files per directory.
async function ignoredDirectories(git: Git) {
  const output = (await git.run(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])).stdout;
  const ignored = new Set(output.split('\0').filter(name => name.endsWith('/')));
  if (ignored.size) {
    const tracked = (await git.run(['ls-files', '-z'])).stdout;
    for (const name of tracked.split('\0')) {
      for (let i = name.indexOf('/'); i >= 0; i = name.indexOf('/', i + 1)) {
        ignored.delete(name.slice(0, i + 1));
      }
      if (!ignored.size) break;
    }
  }
  return Array.from(ignored, name => resolve(git.path, name));
}

/** Events invalidate derived data, never claim that a Git observation succeeded. */
export class ObservationScheduler {
  onActivity?: (workspaceIds: string[]) => void;
  onRefsChanged?: (paths: string[], repositories: string[]) => void;
  readonly instanceId = randomUUID();
  revision = 0;
  rosterRevision = 0;
  private workspaceVersions = new Map<string, number>();
  private repositoryVersions = new Map<string, number>();
  private repos = new Map<string, Repo>();
  private workspaces = new Map<string, Set<string>>();
  private workspaceDemand = new Map<string, number>();
  private nextRetention = Infinity;
  private retiring = new Set<Promise<void>>();
  private workspaceEpochs = new Map<string, number>();
  private retired = new Set<string>();
  private registrationEpoch = 0;
  private changeSequence = 0;
  private watches = new Map<string, Watch>();
  private closed = false;
  private timer?: ReturnType<typeof setInterval>;
  private options: Required<SchedulerOptions>;
  private sourceFacts = new Map<string,{head:string;working:string;refs?:string}>();
  constructor(options: SchedulerOptions = {}) {
    this.options = { subscribe: nativeWatcher.subscribe, leaseMs: OBSERVATION_POLICY.leaseMs, reconcileMs: 300_000,
      degradedMs: 30_000, debounceMs: 300, maxWaitMs: 1_000, subscribeMs: 5_000, retentionMs: 300_000, internalPaths: [], ...options };
    this.options.internalPaths = this.options.internalPaths.map(path => resolve(path));
  }
  private renew(workspace: string, now = Date.now()) {
    this.workspaceDemand.set(workspace, now);
    this.nextRetention = Math.min(this.nextRetention, now + this.options.retentionMs);
  }

  private attach(workspace: string, path: string) {
    let repo = this.repos.get(path);
    if (!repo) {
      repo = { path, working: 0, sourceWorking: 0, refs: 0, lease: 0, verified: Date.now(), issue: null,
        retryAt: 0, failures: 0, owners: new Set(), watches: new Set(), firstEvent: 0, pendingWorking: false, pendingSource: false, pendingRefs: false, pendingActivity: false };
      this.repos.set(path, repo);
    }
    const paths = this.workspaces.get(workspace) || new Set<string>();
    paths.add(path);
    this.workspaces.set(workspace, paths);
    repo.owners.add(workspace);
    this.renew(workspace);
    return repo;
  }

  /** Git demand records paths without opening recursive OS watches or warming them. */
  async track(workspace: string, path: string) {
    const globalEpoch = this.registrationEpoch, epoch = this.workspaceEpochs.get(workspace);
    path = await canonicalAsync(path);
    if (this.closed || globalEpoch !== this.registrationEpoch || this.retired.has(workspace) ||
        epoch !== this.workspaceEpochs.get(workspace)) return;
    this.attach(workspace, path);
  }
  sourceObserved(path: string, head: string, working: string, refs?: string) {
    const repo = this.repos.get(path);
    if (this.closed || !repo) return;
    // A successful foreground read proves its own facts. The native subscriber
    // still owes pending notifications, and only a successful watch can clear
    // a subscription failure or cancel its recovery.
    const old = this.sourceFacts.get(path);
    if (!old || old.head !== head || (refs !== undefined && old.refs !== refs)) {
      repo.refs++;
      this.revision++;
    }
    if (!old || old.head !== head || old.working !== working) {
      repo.working++;
      repo.sourceWorking++;
      this.revision++;
    }
    this.sourceFacts.delete(path);
    this.sourceFacts.set(path, { head, working, refs: refs ?? old?.refs });
    while (this.sourceFacts.size > 1000) this.sourceFacts.delete(this.sourceFacts.keys().next().value!);
    repo.verified = Date.now();
    repo.successfulAt = new Date(repo.verified).toISOString();
    repo.sourceReady = !repo.issue;
  }
  async register(workspace: string, path: string, _refresh?: () => Promise<unknown>, waitForWatch = true) {
    const globalEpoch = this.registrationEpoch, epoch = this.workspaceEpochs.get(workspace) || 0;
    path = await canonicalAsync(path);
    if (this.closed || globalEpoch !== this.registrationEpoch || this.retired.has(workspace) || epoch !== (this.workspaceEpochs.get(workspace) || 0)) return;
    const repo = this.attach(workspace, path);
    this.touch(repo);
    const preparing = repo.ready || this.prepare(repo);
    const ready=preparing.then(()=>{
      if(this.closed||globalEpoch!==this.registrationEpoch||this.retired.has(workspace)||epoch!==(this.workspaceEpochs.get(workspace)||0)||this.repos.get(path)!==repo)return;
      // Subscription preparation may outlast a short lease. The awaited
      // registration becomes active when it is ready, not while still opening.
      this.renew(workspace);
      this.touch(repo);
    });
    if (waitForWatch) return ready;
    void ready.catch(() => {});
  }
  private touch(repo: Repo) {
    if(!this.timer&&!this.closed){this.timer=setInterval(()=>this.tick(),1000);this.timer.unref();}
    if (repo.lease < Date.now()) { repo.working++; repo.sourceWorking++; repo.refs++; this.revision++; }
    repo.lease = Date.now() + this.options.leaseMs;
  }
  // Called by the lightweight RPC. No filesystem reads or Git processes here.
  versions(workspaceIds: string[]) {
    const now = Date.now();
    // A passive roster has no subscriptions to reconcile. Visiting a single
    // workspace should not walk the other tracked repositories on every RPC.
    if (this.timer || now > this.nextRetention) this.tick();
    const paths = new Set<string>();
    for (const id of workspaceIds) {
      const registered = this.workspaces.get(id);
      if (!registered) continue;
      this.renew(id, now);
      for (const path of registered) paths.add(path);
    }
    const tokens: Record<string, string> = { roster: String(this.rosterRevision) };
    for (const path of paths) {
      const repo = this.repos.get(path)!;
      if (repo.watches.size || repo.ready) this.touch(repo);
      tokens[path + '#working'] = this.token(path);
      tokens[path + '#refs'] = this.token(path, 'refs');
      tokens[path + '#source'] = this.statusToken(path);
    }
    for (const id of workspaceIds) tokens[`workspace:${id}`] = this.workspaceToken(id);
    const selected = [...paths];
    return { instanceId: this.instanceId, revision: this.revision, rosterRevision: this.rosterRevision,
      workspaceVersions: Object.fromEntries(workspaceIds.map(id => [id, this.workspaceVersions.get(id) || 0])),
      repositoryVersions: Object.fromEntries(selected.map(path => [path, this.repositoryVersions.get(path) || 0])),
      tokens,
      repositories: selected.map(path => {
        const r = this.repos.get(path)!;
        return { path, revision: `${r.working}:${r.refs}`, refreshing: false, sourceReady:!!r.sourceReady&&!r.issue, sourcePending:r.pendingSource,
          issue: r.issue, lastSuccessfulAt: r.successfulAt || null, lastVerifiedAt: new Date(r.verified).toISOString() };
      }) };
  }
  token(path: string, scope: 'working' | 'refs' = 'working') {
    const r = this.repos.get(path) || this.repos.get(resolve(path));
    return `${this.instanceId}:${r?.refs || 0}:${scope === 'working' ? r?.working || 0 : ''}`;
  }
  // A material request already tracked this path. Avoid allocating the full
  // workspace version map once for every repository in a multi-root read.
  canReuseSource(workspace: string, path: string) {
    const repo = this.repos.get(path);
    if (this.closed || !repo?.owners.has(workspace)) return false;
    if (repo.watches.size || repo.ready) {
      if (repo.lease <= Date.now()) return false;
      this.touch(repo);
    }
    return !!repo.sourceReady && !repo.pendingSource && !repo.issue;
  }
  // In-flight readers need to see invalidation before the debounced UI token
  // changes. Publishing a read (or file statistics) is not a new source event.
  sourceChange(path: string) { return this.repos.get(path)?.sourceChange ?? 0; }
  /** Statistics publication changes UI observations, but not original index/worktree status. */
  statusToken(path: string) {
    const r = this.repos.get(path) || this.repos.get(resolve(path));
    return `${this.instanceId}:${r?.sourceWorking || 0}`;
  }
  workspaceToken(id: string) { return [...(this.workspaces.get(id) || [])].map(path => this.token(path)).join(':'); }
  observed(path: string) { const r = this.repos.get(path); if (r) r.successfulAt = new Date().toISOString(); }
  published(scope?: { workspaceId?: string; repoPath?: string }) {
    this.revision++;
    if (scope?.workspaceId) this.workspaceVersions.set(scope.workspaceId, (this.workspaceVersions.get(scope.workspaceId) || 0) + 1);
    if (scope?.repoPath) this.repositoryVersions.set(scope.repoPath, (this.repositoryVersions.get(scope.repoPath) || 0) + 1);
  }
  rosterChanged() { this.rosterRevision++; this.revision++; }
  statisticsChanged(path: string) {
    const repo = this.repos.get(path);
    if (repo) this.event(repo, true, false, false, false);
  }
  filesChanged(workspace: string, paths: string[]) {
    for (const path of this.workspaces.get(workspace) || []) if (paths.some(changed => changed === path || changed.startsWith(path + '/'))) { const repo = this.repos.get(path); if (repo) this.event(repo, true, false, true); }
    this.published({ workspaceId: workspace });
  }
  activateWorkspace(id: string) { this.retired.delete(id); }
  retireWorkspace(id: string) {
    if (this.workspaceEpochs.size >= 1000) { this.workspaceEpochs.clear(); this.registrationEpoch++; }
    if (this.retired.size >= 1000) this.retired.delete(this.retired.values().next().value!);
    this.retired.add(id); this.workspaceEpochs.set(id, (this.workspaceEpochs.get(id) || 0)+1);
    this.detach(id);
  }
  private detach(id: string) {
    const paths = this.workspaces.get(id);
    this.workspaces.delete(id);
    this.workspaceDemand.delete(id);
    this.workspaceVersions.delete(id);
    if (!paths) return;
    for (const path of paths) {
      const repo = this.repos.get(path);
      if (!repo || !repo.owners.delete(id) || repo.owners.size) continue;
      // Detach the retired instance before awaiting any native unsubscribe.
      // A replacement at this path must get its own subscription generation.
      this.repos.delete(path);
      this.sourceFacts.delete(path);
      this.repositoryVersions.delete(path);
      clearTimeout(repo.timer);
      this.stopWatching(repo);
    }
  }
  reconcileWorkspaces(workspaces: { id: string; state?: string }[]) {
    if (workspaces.some(w => w.state === 'record_invalid')) return;
    const ids = new Set(workspaces.filter(w => w.state !== 'removed').map(w => w.id));
    for (const id of this.workspaces.keys()) if (!ids.has(id)) this.retireWorkspace(id);
    for (const id of ids) this.retired.delete(id);
  }
  force(workspace?: string) {
    for (const r of this.repos.values()) if (!workspace || this.workspaces.get(workspace)?.has(r.path)) {
      if (workspace&&(r.watches.size||r.ready)) this.touch(r);
      this.event(r, true, true, true, true, false);
    }
    this.revision++;
  }
  private prepare(repo: Repo): Promise<void> {
    if (this.closed || this.repos.get(repo.path) !== repo) return Promise.resolve();
    repo.preparing = true;
    const promise = (async () => {
      try {
        try { await access(repo.path, constants.R_OK | constants.X_OK); }
        catch (error) { throw new WorkbenchError((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'repository_missing' : 'repository_access_denied', 'Repository directory is not accessible'); }
        const git = new Git(repo.path, 3_000, Date.now() + 10_000, undefined, true);
        if (await git.root() !== repo.path)
          throw new WorkbenchError('repository_root_mismatch', 'Observation requires an exact Git worktree root');
        const gitDir = await canonicalAsync(await git.text(['rev-parse', '--absolute-git-dir']));
        const commonDir = await canonicalAsync(resolve(repo.path, await git.text(['rev-parse', '--git-common-dir'])));
        const ignored = await ignoredDirectories(git);
        await this.watch(repo, repo.path, [join(repo.path, '.git'), ...ignored, ...this.options.internalPaths.filter(path => this.internal(repo, path))], false);
        await this.watch(repo, gitDir, [join(gitDir, 'objects')], true);
        if (commonDir !== gitDir) await this.watch(repo, commonDir, [join(commonDir, 'objects'), join(commonDir, 'worktrees')], true);
        if (this.closed || this.repos.get(repo.path) !== repo) return;
        repo.issue = null; repo.failures = 0; repo.retryAt = 0; repo.sourceReady=true;repo.working++;repo.refs++; this.revision++;
      } catch (error) {
        if (this.closed || this.repos.get(repo.path) !== repo) return;
        repo.sourceReady=false;repo.issue = error instanceof WorkbenchError ? error.code : 'watcher_unavailable';
        repo.retryAt = repo.issue === 'repository_missing' || repo.issue === 'repository_root_mismatch' || repo.issue === 'repository_access_denied'
          ? Date.now() + this.options.degradedMs
          : Date.now() + Math.min(300_000, 5_000 * 2 ** Math.min(6, repo.failures++));
        this.revision++;
      } finally { repo.preparing = false; }
    })();
    repo.ready = promise;
    return promise;
  }
  private async watch(repo: Repo, path: string, ignore: string[], metadata: boolean) {
    if (this.closed || this.repos.get(repo.path) !== repo) return;
    let item = this.watches.get(path);
    if (!item) {
      const users = new Set<Repo>();
      let timer: ReturnType<typeof setTimeout> | undefined, expired = false;
      const pending = this.options.subscribe(path, (error, events) => {
        if (this.closed || expired) return;
        if (!error && metadata) {
          const changed = events.filter(event => /^(HEAD|commondir|packed-refs|reftable\/tables\.list|refs\/.+)$/.test(relative(path, event.path).replaceAll('\\', '/'))
            && !event.path.endsWith('.lock')).map(event => resolve(event.path));
          if (changed.length) this.onRefsChanged?.(changed, [...users].map(user => user.path));
        }
        for (const r of users) {
          if (error) { r.sourceReady=false;r.issue = error instanceof WorkbenchError?error.code:'watcher_unavailable'; r.retryAt = Date.now() + 5_000; this.revision++; continue; }
          const paths = events.filter(e => metadata || !this.internal(r, e.path)).map(e => relative(path, e.path).replaceAll('\\', '/')).filter(value => !value.split('/').some(part => part.startsWith('.workbench-transfer-')));
          if (!paths.length) continue;
          const refs = metadata && paths.some(p => /^(HEAD|refs(?:\/|$)|packed-refs|config|shallow)/.test(p));
          const working = !metadata || paths.some(p => /^(index|HEAD|config|info\/exclude)/.test(p));
          if (working || refs) this.event(r, working, refs);
          if ((!metadata && paths.some(p => p.endsWith('.gitignore'))) || (metadata && paths.some(p => /^(index|config|info\/exclude)$/.test(p)))) {
            r.issue = 'watcher_reconfiguring'; r.retryAt = Date.now();
          }
        }
      }, { ignore });
      let cancel = () => {};
      const promise = new Promise<Subscription | null>((resolvePromise, reject) => {
        cancel = () => { expired = true; clearTimeout(timer); resolvePromise(null); };
        timer = setTimeout(() => { expired = true; reject(new WorkbenchError('watcher_subscribe_timeout', 'Watcher subscription timed out')); }, this.options.subscribeMs);
        pending.then(subscription => {
          clearTimeout(timer);
          if (expired || this.closed) { void subscription.unsubscribe().catch(() => {}); resolvePromise(null); }
          else resolvePromise(subscription);
        }, error => { clearTimeout(timer); reject(error); });
      });
      item = { users, promise, close: cancel };
      this.watches.set(path, item);
      void promise.catch(() => { if (this.watches.get(path) === item) this.watches.delete(path); });
    }
    item.users.add(repo); repo.watches.add(path);
    await item.promise;
  }
  private internal(repo: Repo, path: string) {
    return this.options.internalPaths.some(root => {
      const part = relative(repo.path, root), child = relative(root, path);
      return !!part && !isAbsolute(part) && part !== '..' && !part.startsWith('../') && !part.startsWith('..\\')
        && !isAbsolute(child) && child !== '..' && !child.startsWith('../') && !child.startsWith('..\\');
    });
  }
  private event(repo: Repo, working: boolean, refs: boolean, immediate = false, source = true, activity = true) {
    if (source && (working || refs)) repo.sourceChange = ++this.changeSequence;
    repo.pendingWorking ||= working; repo.pendingRefs ||= refs;
    repo.pendingSource ||= (working || refs) && source;
    repo.pendingActivity ||= (working || refs) && source && activity;
    repo.firstEvent ||= Date.now();
    clearTimeout(repo.timer);
    const flush = () => {
      repo.timer = undefined; repo.firstEvent = 0;
      if (repo.pendingActivity) this.onActivity?.([...repo.owners]);
      if (repo.pendingWorking) repo.working++;
      if (repo.pendingSource) repo.sourceWorking++;
      if (repo.pendingRefs) repo.refs++;
      repo.pendingWorking = repo.pendingSource = repo.pendingRefs = repo.pendingActivity = false; this.revision++;
      // Invalidations stay cheap; the next explicit demand owns the read.
    };
    if (immediate) flush();
    else { repo.timer = setTimeout(flush, Math.max(0, Math.min(this.options.debounceMs, this.options.maxWaitMs - (Date.now() - repo.firstEvent)))); repo.timer.unref(); }
  }
  private stopWatching(repo: Repo) {
    // A pending unsubscribe is not a ready subscription. Reopening during
    // cleanup must start a new preparation even before the next timer tick.
    if (!repo.ready && !repo.watches.size) return;
    const ready = repo.ready;
    repo.ready = undefined;
    const closing = Promise.allSettled([ready, this.release(repo)]).then(() => {});
    this.retiring.add(closing);
    void closing.finally(() => this.retiring.delete(closing));
  }
  private async release(repo: Repo) {
    repo.sourceReady = false;
    const closing = [];
    for (const path of repo.watches) {
      const item = this.watches.get(path);
      if (!item || !item.users.delete(repo) || item.users.size) continue;
      this.watches.delete(path);
      item.close?.();
      closing.push(item.promise.then(s => s?.unsubscribe()));
    }
    repo.watches.clear();
    await Promise.allSettled(closing);
  }
  private tick() {
    if (this.closed) return;
    const now = Date.now();
    if (now > this.nextRetention) {
      this.nextRetention = Infinity;
      for (const [id, demandedAt] of this.workspaceDemand) {
        const expiry = demandedAt + this.options.retentionMs;
        if (now <= expiry) this.nextRetention = Math.min(this.nextRetention, expiry);
        else if ([...(this.workspaces.get(id) || [])].some(path => this.repos.get(path)?.preparing)) this.renew(id, now);
        else this.detach(id);
      }
    }
    let active = false;
    for (const repo of this.repos.values()) {
      if (repo.preparing) { active = true; continue; }
      if (repo.lease <= now) {
        this.stopWatching(repo);
        continue;
      }
      active = true;
      if (!repo.ready) { void this.prepare(repo); continue; }
      if (repo.issue && repo.retryAt <= Date.now()) {
        repo.retryAt = Date.now() + 300_000;
        const retry: Promise<void> = this.release(repo).then(() => {
          if (repo.ready !== retry) return;
          if (repo.lease > Date.now()) return this.prepare(repo);
          repo.ready = undefined;
        });
        repo.ready = retry;
      }
      if (Date.now() - repo.verified >= (repo.issue ? this.options.degradedMs : this.options.reconcileMs)) {
        repo.verified = Date.now(); this.event(repo, true, true, true);
      }
    }
    if (this.timer && !active) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
  health() { return { instanceId: this.instanceId, revision: this.revision, watchedDirectories: this.watches.size,
    repositories: this.repos.size, workspaceRegistrations: this.workspaces.size, activeRepositories: [...this.repos.values()].filter(r => r.lease > Date.now()).length,
    issues: [...new Set([...this.repos.values()].map(r => r.issue).filter(Boolean))],
    ...(this.options.subscribe===nativeWatcher.subscribe?{nativeWatcher:nativeWatcher.health()}:{}) }; }
  async close() {
    this.closed = true; clearInterval(this.timer);
    for (const repo of this.repos.values()) { clearTimeout(repo.timer); await this.release(repo); }
    await Promise.allSettled([...this.retiring, ...[...this.repos.values()].map(r => r.ready)]);
  }
}
