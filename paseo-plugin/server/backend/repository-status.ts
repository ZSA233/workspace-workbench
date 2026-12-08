import { Git } from './git.ts';
import type { ObservationCache } from './cache.ts';
import type { ObservationScheduler } from './observation-scheduler.ts';
import { hash, now, WorkbenchError } from './storage.ts';
import { awaitSharedRead } from './read-cancellation.ts';

export type RawStatus = { rows: Array<[string, string]>; version: string; observedAt: string };
/** Original XY records shared by the Git view and file decorations, within the existing cache budget. */
export class RepositoryStatus {
  private producers = new Set<AbortController>();
  private closed = false;
  private generations = new Map<string, number>();
  private refreshed = new Map<string, number>();
  private refreshes = new Map<string, Promise<RawStatus>>();
  private readings = new Map<string, Promise<RawStatus>>();
  private serial = 0;
  readonly cache: ObservationCache;
  readonly scheduler: ObservationScheduler;
  readonly timeout: number;
  readonly clock: () => number;
  constructor(cache: ObservationCache, scheduler: ObservationScheduler, timeout: number, clock = Date.now) { this.cache = cache; this.scheduler = scheduler; this.timeout = timeout; this.clock = clock; }
  version(workspaceId: string, path: string, instance = '') {
    return `${this.scheduler.statusToken(path)}:${this.cache.workspaceEpoch(workspaceId)}:${hash(instance)}:${this.generations.get(path) || 0}`;
  }
  /** One user demand owns a fresh status; sibling consumers join it. No expiry timer. */
  refresh(workspaceId:string,path:string,gitlinkRoot=false,instance='',signal?:AbortSignal,force=false):Promise<RawStatus>{
    const key=`${path}:${gitlinkRoot}:${hash(instance)}`,active=this.refreshes.get(key);
    if(active)return awaitSharedRead(()=>active,signal);
    const version=this.version(workspaceId,path,instance),cached=this.cache.peek(`raw-status:v1:${hash(path)}:${gitlinkRoot}:${hash(instance)}`,version);
    if(!force&&cached&&this.clock()-Math.max(this.refreshed.get(key)??-Infinity,Date.parse(cached.observedAt||'')||-Infinity)<1500)return this.read(workspaceId,path,gitlinkRoot,instance,signal);
    const reading=this.readings.get(`${key}:${version}`);if(reading)return awaitSharedRead(()=>reading,signal);
    this.generations.delete(path);this.generations.set(path,++this.serial);while(this.generations.size>1000)this.generations.delete(this.generations.keys().next().value!);
    const flight=this.read(workspaceId,path,gitlinkRoot,instance).then(value=>{this.refreshed.delete(key);this.refreshed.set(key,this.clock());while(this.refreshed.size>512)this.refreshed.delete(this.refreshed.keys().next().value!);return value;}).finally(()=>{if(this.refreshes.get(key)===flight)this.refreshes.delete(key);});
    this.refreshes.set(key,flight);return awaitSharedRead(()=>flight,signal);
  }
  /** Publishing a newly observed source token must not run status a second time. */
  adopt(workspaceId:string,path:string,rows:RawStatus['rows'],gitlinkRoot=false,instance=''){
    const version=this.version(workspaceId,path,instance);
    this.cache.publish(`raw-status:v1:${hash(path)}:${gitlinkRoot}:${hash(instance)}`,version,{rows,version,observedAt:now(),observation:{state:'ready'}},{workspaceId,repoPath:path});
  }
  async read(workspaceId: string, path: string, gitlinkRoot = false, instance = '', signal?:AbortSignal): Promise<RawStatus> {
    const key=`${path}:${gitlinkRoot}:${hash(instance)}:${this.version(workspaceId,path,instance)}`;
    let flight=this.readings.get(key);
    if(!flight){flight=this.load(workspaceId,path,gitlinkRoot,instance).finally(()=>{if(this.readings.get(key)===flight)this.readings.delete(key);});this.readings.set(key,flight);}
    return awaitSharedRead(()=>flight!,signal);
  }
  private async load(workspaceId:string,path:string,gitlinkRoot:boolean,instance:string):Promise<RawStatus>{
    const version = this.version(workspaceId, path, instance);
    const value = await this.cache.read(`raw-status:v1:${hash(path)}:${gitlinkRoot}:${hash(instance)}`, version, async () => {
      if (this.closed) throw new WorkbenchError('observer_closed', 'Git status reader is closed');
      const abort = new AbortController(); this.producers.add(abort);
      const timer = setTimeout(() => abort.abort(), Math.min(30_000, this.timeout)); timer.unref();
      try {
        const git = new Git(path, this.timeout, Date.now() + Math.min(30_000, this.timeout), abort.signal);
        if (await git.root() !== path) throw new WorkbenchError('repository_root_mismatch', 'Expected the registered Git worktree root');
        const rows = await git.status(gitlinkRoot);
        return { rows, version, observedAt: now(), observation: { state: 'ready' } };
      } finally { clearTimeout(timer); this.producers.delete(abort); }
    }, true, true, { workspaceId, repoPath: path });
    if (value.version !== version) throw new WorkbenchError('observation_superseded', 'An older Git status read finished after invalidation');
    return { rows: value.rows, version: value.version, observedAt: value.observedAt };
  }
  close() { this.closed = true; for (const abort of this.producers) abort.abort(); }
}
