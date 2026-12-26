import * as watcher from '@parcel/watcher';
import {mkdtemp,opendir,realpath,rm,writeFile} from '../io/fs-promises.ts';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {WorkbenchError} from './storage.ts';
import {isolatedKqueueSubscribe,nativeWatcherProcessHealth} from './native-watcher-process.ts';

// kqueue is implemented and documented by @parcel/watcher 2.5.6, but omitted
// from that release's TypeScript BackendType union.
type Options=Omit<watcher.Options,'backend'>&{backend?:watcher.BackendType|'kqueue'};
type Subscribe=(path:string,callback:watcher.SubscribeCallback,options?:Options)=>Promise<watcher.AsyncSubscription>;
type Dependencies={platform?:string;subscribe?:Subscribe;probeMs?:number;entryBudget?:number};
const native:Subscribe=(path,callback,options)=>options?.backend==='kqueue'
  ?isolatedKqueueSubscribe(path,callback,options as watcher.Options)
  :watcher.subscribe(path,callback,options as watcher.Options);

function descriptorBudget(){
  // The inherited soft limit can be much higher than the practical spawn
  // budget on macOS. Leave substantial room for Git, sockets and worker I/O.
  // This fallback must never consume a whole process's descriptor table.
  try{const limit=Number((process.report.getReport() as any).userLimits?.open_files?.soft);if(Number.isFinite(limit))return Math.max(0,Math.min(4096,Math.floor((limit-128)/2)));}catch{}
  return 4096;
}

/** One private, owned canary per backend process. A fulfilled subscribe is not
 * evidence that macOS actually delivers events. Late subscriptions retire only
 * themselves; cleanup never removes a directory with an uncertain live watch. */
async function deliveryProbe(subscribe: Subscribe, timeout: number) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'workbench-watch-probe-')));
  const file = join(directory, 'event');
  return new Promise<(() => void) | undefined>((resolveProbe) => {
    let settled = false, retired = false;
    let pending: Promise<watcher.AsyncSubscription>;
    const retire = () => {
      if (retired) return;
      retired = true;
      clearTimeout(timer);
      void pending.then(s => s.unsubscribe(), () => {}).then(() => rm(directory, { recursive: true })).catch(() => {});
    };
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!ok) {
        retire();
        resolveProbe(undefined);
        return;
      }
      // Parcel releases its shared backend when the last subscription closes.
      // Keep the verified event stream alive until a real watch takes over,
      // with a bounded fallback if opening that watch stalls or fails.
      timer = setTimeout(retire, timeout);
      timer.unref();
      resolveProbe(retire);
    };
    let timer = setTimeout(() => finish(false), timeout);
    pending = Promise.resolve().then(() => subscribe(directory, (error, events) => {
      if (error) finish(false);
      else if (events.some(event => event.path === file)) finish(true);
    }));
    void pending.then(async () => {
      if (!settled) await writeFile(file, 'probe', { flag: 'wx' });
    }).catch(() => finish(false));
  });
}

/** Bound the alternative backend's recursive descriptor use before subscribing.
 * The scheduler supplies exact ignore paths; ignored trees are never walked. */
async function entries(path:string,ignore:string[],limit:number){
  const excluded=ignore.map(p=>resolve(p)),pending=[path],deadline=Date.now()+2000;let count=0;
  const skip=(p:string)=>excluded.some(root=>p===root||p.startsWith(root+'/'));
  const add=()=>{if(++count>limit||Date.now()>deadline)throw new WorkbenchError('watcher_resource_budget','Native watcher resource budget exceeded');};
  while(pending.length){const directory=pending.pop()!;if(skip(directory))continue;add();
    try{for await(const entry of await opendir(directory)){const child=join(directory,entry.name);if(skip(child))continue;if(entry.isDirectory())pending.push(child);else add();}}
    catch(error){if(!['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code||''))throw error;}
  }
  return count;
}

export function createNativeWatcher(deps:Dependencies={}){
  const platform=deps.platform||process.platform,subscribe=deps.subscribe||native;
  let backend:'default'|'kqueue'|undefined=platform==='darwin'?undefined:'default',choice:Promise<void>|undefined,used=0;
  let budget:number|undefined=deps.entryBudget;
  let retireProbe: (() => void) | undefined;
  const select = () => choice ||= (async () => {
    if (backend) return;
    retireProbe = await deliveryProbe(subscribe, deps.probeMs ?? 1000);
    backend = retireProbe ? 'default' : 'kqueue';
  })();
  const watch:typeof watcher.subscribe=async(path,callback,options)=>{
    await select();
    if (backend !== 'kqueue') {
      const subscription = await subscribe(path, callback, options);
      retireProbe?.();
      retireProbe = undefined;
      return subscription;
    }
    budget??=descriptorBudget();const count=await entries(path,options?.ignore||[],budget-used);
    if(used+count>budget)throw new WorkbenchError('watcher_resource_budget','Native watcher resource budget exceeded');
    used+=count;
    let held=count,closing:Promise<void>|undefined,checking:Promise<void>|undefined,again=false,failure:Error|undefined,openedOK=false;
    const stop=()=>closing||=(async()=>{const owner=await opened;await owner.unsubscribe();used-=held;held=0;})();
    const fail=(error:unknown)=>{if(failure||closing)return;failure=error instanceof Error?error:new Error(String(error));void stop().catch(()=>{});callback(failure,[]);};
    // Native recursive backends can grow after admission. Recheck only on
    // structural events, sharing the check, and retire this owner if it grows
    // beyond its reservation. There is no additional polling timer.
    const validate=()=>{
      again=true;if(checking||closing)return;
      checking=(async()=>{while(again&&!closing){again=false;const fresh=await entries(path,options?.ignore||[],budget!-used+held);if(closing)return;
        if(used-held+fresh>budget!)throw new WorkbenchError('watcher_resource_budget','Native watcher resource budget exceeded');
        used+=fresh-held;held=fresh;
      }})().catch(fail).finally(()=>{checking=undefined;if(again&&!closing)validate();});
    };
    const opened=Promise.resolve().then(()=>subscribe(path,(error,events)=>{
      if(error){fail(error);return;}if(closing||failure)return;callback(null,events);
      if(events.some(event=>event.type==='create'||event.type==='delete'))validate();
    },{...options,backend:'kqueue'}));
    try{await opened;openedOK=true;if(failure){await stop();throw failure;}return{unsubscribe:stop};}
    catch(error){if(!openedOK){used-=held;held=0;}throw error;}
  };
  return{subscribe:watch,health:()=>({backend:backend||'probing',fallback:backend==='kqueue',reservedEntries:used,...(budget===undefined?{}:{entryBudget:budget}),...(deps.subscribe?{}:{watcherProcess:nativeWatcherProcessHealth()})})};
}
export const nativeWatcher=createNativeWatcher();
