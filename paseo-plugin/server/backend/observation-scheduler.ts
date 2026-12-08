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
  path: string; successfulAt?: string; working: number; sourceWorking: number; refs: number; lease: number; verified: number;
  issue: string | null; retryAt: number; failures: number; ready?: Promise<void>; sourceReady?: boolean;
  watches: Set<string>; firstEvent: number; timer?: ReturnType<typeof setTimeout>;
  pendingWorking: boolean; pendingSource: boolean; pendingRefs: boolean; pendingActivity: boolean;
};
export type SchedulerOptions = {
  subscribe?: typeof watcher.subscribe; leaseMs?: number; reconcileMs?: number;
  degradedMs?: number; debounceMs?: number; maxWaitMs?: number; subscribeMs?: number; retentionMs?: number;
  internalPaths?: string[];
};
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
  private workspaceEpochs = new Map<string, number>();
  private retired = new Set<string>();
  private registrationEpoch = 0;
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
  /** Git demand records paths without opening recursive OS watches or warming them. */
  async track(workspace:string,path:string){
    path=await canonicalAsync(path);if(this.closed||this.retired.has(workspace))return;
    if(!this.repos.has(path))this.repos.set(path,{path,working:0,sourceWorking:0,refs:0,lease:0,verified:Date.now(),issue:null,retryAt:0,failures:0,watches:new Set(),firstEvent:0,pendingWorking:false,pendingSource:false,pendingRefs:false,pendingActivity:false});
    const paths=this.workspaces.get(workspace)||new Set<string>();paths.add(path);this.workspaces.set(workspace,paths);this.workspaceDemand.set(workspace,Date.now());
  }
  sourceObserved(path:string,head:string,working:string,refs?:string){
    const repo=this.repos.get(path);if(this.closed||!repo)return;const old=this.sourceFacts.get(path);
    clearTimeout(repo.timer);repo.timer=undefined;repo.pendingWorking=repo.pendingSource=repo.pendingRefs=repo.pendingActivity=false;repo.firstEvent=0;
    if(!old||old.head!==head||refs!==undefined&&old.refs!==refs){repo.refs++;this.revision++;}
    if(!old||old.head!==head||old.working!==working){repo.working++;repo.sourceWorking++;this.revision++;}
    this.sourceFacts.delete(path);this.sourceFacts.set(path,{head,working,refs:refs??old?.refs});while(this.sourceFacts.size>1000)this.sourceFacts.delete(this.sourceFacts.keys().next().value!);repo.verified=Date.now();repo.successfulAt=new Date().toISOString();repo.sourceReady=true;repo.issue=null;
  }
  async register(workspace: string, path: string, _refresh?: () => Promise<unknown>, waitForWatch = true) {
    const globalEpoch = this.registrationEpoch, epoch = this.workspaceEpochs.get(workspace) || 0;
    path = await canonicalAsync(path);
    if (this.closed || globalEpoch !== this.registrationEpoch || this.retired.has(workspace) || epoch !== (this.workspaceEpochs.get(workspace) || 0)) return;
    let repo = this.repos.get(path);
    if (!repo) {
      repo = { path, working: 0, sourceWorking: 0, refs: 0, lease: 0, verified: Date.now(), issue: null,
        retryAt: 0, failures: 0, watches: new Set(), firstEvent: 0, pendingWorking: false, pendingSource: false, pendingRefs: false, pendingActivity: false };
      this.repos.set(path, repo);
    }
    const paths = this.workspaces.get(workspace) || new Set<string>(); paths.add(path); this.workspaces.set(workspace, paths);
    this.workspaceDemand.set(workspace, Date.now());
    this.touch(repo);
    const preparing = repo.ready || this.prepare(repo);
    const ready=preparing.then(()=>{
      if(this.closed||globalEpoch!==this.registrationEpoch||this.retired.has(workspace)||epoch!==(this.workspaceEpochs.get(workspace)||0)||this.repos.get(path)!==repo)return;
      // Subscription preparation may outlast a short lease. The awaited
      // registration becomes active when it is ready, not while still opening.
      const current=this.workspaces.get(workspace)||new Set<string>();current.add(path);this.workspaces.set(workspace,current);
      this.workspaceDemand.set(workspace,Date.now());this.touch(repo);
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
    this.tick();
    for (const id of workspaceIds) {
      if (this.workspaces.has(id)) this.workspaceDemand.set(id, Date.now());
      for (const path of this.workspaces.get(id) || []) {const repo=this.repos.get(path)!;if(repo.watches.size||repo.ready)this.touch(repo);}
    }
    const tokens: Record<string, string> = { roster: String(this.rosterRevision) };
    for (const id of workspaceIds) {
      tokens[`workspace:${id}`] = this.workspaceToken(id);
      for (const path of this.workspaces.get(id) || []) {for (const scope of ['working', 'refs'] as const) tokens[`${path}#${scope}`] = this.token(path, scope);tokens[`${path}#source`]=this.statusToken(path);}
    }
    return { instanceId: this.instanceId, revision: this.revision, rosterRevision: this.rosterRevision,
      workspaceVersions: Object.fromEntries(workspaceIds.map(id => [id, this.workspaceVersions.get(id) || 0])),
      repositoryVersions: Object.fromEntries([...new Set(workspaceIds.flatMap(id => [...(this.workspaces.get(id) || [])]))].map(path => [path, this.repositoryVersions.get(path) || 0])),
      tokens,
      repositories: [...new Set(workspaceIds.flatMap(id => [...(this.workspaces.get(id) || [])]))].map(path => {
        const r = this.repos.get(path)!;
        return { path, revision: `${r.working}:${r.refs}`, refreshing: false, sourceReady:!!r.sourceReady&&!r.issue, sourcePending:r.pendingSource,
          issue: r.issue, lastSuccessfulAt: r.successfulAt || null, lastVerifiedAt: new Date(r.verified).toISOString() };
      }) };
  }
  token(path: string, scope: 'working' | 'refs' = 'working') {
    const r = this.repos.get(path) || this.repos.get(resolve(path));
    return `${this.instanceId}:${r?.refs || 0}:${scope === 'working' ? r?.working || 0 : ''}`;
  }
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
    const paths = this.workspaces.get(id) || new Set<string>();
    this.workspaces.delete(id); this.workspaceDemand.delete(id); this.workspaceVersions.delete(id);
    for (const path of paths) if (![...this.workspaces.values()].some(set => set.has(path))) {
      const repo = this.repos.get(path); if (!repo) continue;
      repo.lease = 0; clearTimeout(repo.timer); repo.timer = undefined;
      void (repo.ready || Promise.resolve()).then(() => this.release(repo)).then(() => { if (![...this.workspaces.values()].some(set => set.has(path))) { this.repos.delete(path); this.repositoryVersions.delete(path); } });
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
    if (this.closed) return Promise.resolve();
    const promise = (async () => {
      try {
        try { await access(repo.path, constants.R_OK | constants.X_OK); }
        catch (error) { throw new WorkbenchError((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'repository_missing' : 'repository_access_denied', 'Repository directory is not accessible'); }
        const git = new Git(repo.path, 3_000, Date.now() + 10_000, undefined, true);
        if (await git.root() !== repo.path)
          throw new WorkbenchError('repository_root_mismatch', 'Observation requires an exact Git worktree root');
        const gitDir = await canonicalAsync(await git.text(['rev-parse', '--absolute-git-dir']));
        const commonDir = await canonicalAsync(resolve(repo.path, await git.text(['rev-parse', '--git-common-dir'])));
        const tracked = (await git.text(['ls-files', '-z'])).split('\0').filter(Boolean);
        const ignored = (await git.text(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']))
          .split('\0').filter(p => p.endsWith('/') && !tracked.some(t => t.startsWith(p))).map(p => resolve(repo.path, p));
        await this.watch(repo, repo.path, [join(repo.path, '.git'), ...ignored, ...this.options.internalPaths.filter(path => this.internal(repo, path))], false);
        await this.watch(repo, gitDir, [join(gitDir, 'objects')], true);
        if (commonDir !== gitDir) await this.watch(repo, commonDir, [join(commonDir, 'objects'), join(commonDir, 'worktrees')], true);
        if (this.closed) return;
        repo.issue = null; repo.failures = 0; repo.retryAt = 0; repo.sourceReady=true;repo.working++;repo.refs++; this.revision++;
      } catch (error) {
        repo.sourceReady=false;repo.issue = error instanceof WorkbenchError ? error.code : 'watcher_unavailable';
        repo.retryAt = repo.issue === 'repository_missing' || repo.issue === 'repository_root_mismatch' || repo.issue === 'repository_access_denied'
          ? Date.now() + this.options.degradedMs
          : Date.now() + Math.min(300_000, 5_000 * 2 ** Math.min(6, repo.failures++));
        this.revision++;
      }
    })();
    repo.ready = promise;
    return promise;
  }
  private async watch(repo: Repo, path: string, ignore: string[], metadata: boolean) {
    if (this.closed) return;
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
    repo.pendingWorking ||= working; repo.pendingRefs ||= refs;
    repo.pendingSource ||= (working || refs) && source;
    repo.pendingActivity ||= (working || refs) && source && activity;
    repo.firstEvent ||= Date.now();
    clearTimeout(repo.timer);
    const flush = () => {
      repo.timer = undefined; repo.firstEvent = 0;
      if (repo.pendingActivity) this.onActivity?.([...this.workspaces].filter(([, paths]) => paths.has(repo.path)).map(([id]) => id));
      if (repo.pendingWorking) repo.working++;
      if (repo.pendingSource) repo.sourceWorking++;
      if (repo.pendingRefs) repo.refs++;
      repo.pendingWorking = repo.pendingSource = repo.pendingRefs = repo.pendingActivity = false; this.revision++;
      // Invalidations stay cheap; the next explicit demand owns the read.
    };
    if (immediate) flush();
    else { repo.timer = setTimeout(flush, Math.max(0, Math.min(this.options.debounceMs, this.options.maxWaitMs - (Date.now() - repo.firstEvent)))); repo.timer.unref(); }
  }
  private async release(repo: Repo) {
    repo.sourceReady=false;
    for (const path of repo.watches) {
      const item = this.watches.get(path); if (!item) continue;
      item.users.delete(repo);
      if (!item.users.size) { this.watches.delete(path); item.close?.(); await item.promise.then(s => s?.unsubscribe()).catch(() => {}); }
    }
    repo.watches.clear();
  }
  private tick() {
    if (this.closed) return;
    const now = Date.now();
    for (const [id, demandedAt] of this.workspaceDemand) if (now - demandedAt > this.options.retentionMs) {
      this.workspaceDemand.delete(id);
      this.workspaces.delete(id);
      this.workspaceVersions.delete(id);
    }
    for (const repo of this.repos.values()) {
      if (repo.lease <= Date.now()) {
        if (repo.watches.size) repo.ready = this.release(repo).finally(() => { repo.ready = undefined; });
        continue;
      }
      if (!repo.ready) { void this.prepare(repo); continue; }
      if (repo.issue && repo.retryAt <= Date.now()) {
        repo.retryAt = Date.now() + 300_000;
        repo.ready = this.release(repo).then(() => this.prepare(repo));
      }
      if (Date.now() - repo.verified >= (repo.issue ? this.options.degradedMs : this.options.reconcileMs)) {
        repo.verified = Date.now(); this.event(repo, true, true, true);
      }
    }
    const referenced = new Set([...this.workspaces.values()].flatMap(paths => [...paths]));
    for (const [path, repo] of this.repos) if (!referenced.has(path) && repo.lease <= now && !repo.watches.size && !repo.ready) {
      this.repos.delete(path);
      this.repositoryVersions.delete(path);
    }
    if(this.timer&&![...this.repos.values()].some(repo=>repo.lease>now)){clearInterval(this.timer);this.timer=undefined;}
  }
  health() { return { instanceId: this.instanceId, revision: this.revision, watchedDirectories: this.watches.size,
    repositories: this.repos.size, workspaceRegistrations: this.workspaces.size, activeRepositories: [...this.repos.values()].filter(r => r.lease > Date.now()).length,
    issues: [...new Set([...this.repos.values()].map(r => r.issue).filter(Boolean))],
    ...(this.options.subscribe===nativeWatcher.subscribe?{nativeWatcher:nativeWatcher.health()}:{}) }; }
  async close() {
    this.closed = true; clearInterval(this.timer);
    for (const repo of this.repos.values()) { clearTimeout(repo.timer); await this.release(repo); }
    await Promise.allSettled([...this.repos.values()].map(r => r.ready));
  }
}
