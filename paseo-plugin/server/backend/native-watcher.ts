import * as watcher from '@parcel/watcher';
import {mkdtemp,opendir,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {WorkbenchError} from './storage.ts';

// kqueue is implemented and documented by @parcel/watcher 2.5.6, but omitted
// from that release's TypeScript BackendType union.
type Options=Omit<watcher.Options,'backend'>&{backend?:watcher.BackendType|'kqueue'};
type Subscribe=(path:string,callback:watcher.SubscribeCallback,options?:Options)=>Promise<watcher.AsyncSubscription>;
type Dependencies={platform?:string;subscribe?:Subscribe;probeMs?:number;entryBudget?:number};
const native:Subscribe=(path,callback,options)=>watcher.subscribe(path,callback,options as watcher.Options);

function descriptorBudget(){
  try{const limit=Number((process.report.getReport() as any).userLimits?.open_files?.soft);if(Number.isFinite(limit))return Math.max(0,Math.min(131072,Math.floor((limit-128)/2)));}catch{}
  return 4096;
}

/** One private, owned canary per backend process. A fulfilled subscribe is not
 * evidence that macOS actually delivers events. Late subscriptions retire only
 * themselves; cleanup never removes a directory with an uncertain live watch. */
async function delivers(subscribe:Subscribe,timeout:number){
  const directory=await realpath(await mkdtemp(join(tmpdir(),'workbench-watch-probe-'))),file=join(directory,'event');
  return new Promise<boolean>(resolveProbe=>{
    let settled=false,pending:Promise<watcher.AsyncSubscription>;
    const finish=(ok:boolean)=>{
      if(settled)return;settled=true;clearTimeout(timer);resolveProbe(ok);
      void pending.then(s=>s.unsubscribe(),()=>{}).then(()=>rm(directory,{recursive:true})).catch(()=>{});
    };
    const timer=setTimeout(()=>finish(false),timeout);
    pending=Promise.resolve().then(()=>subscribe(directory,(error,events)=>{
      if(error)finish(false);else if(events.some(event=>event.path===file))finish(true);
    }));
    void pending.then(async()=>{if(!settled)await writeFile(file,'probe',{flag:'wx'});}).catch(()=>finish(false));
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
  const select=()=>choice||=(async()=>{if(backend)return;backend=await delivers(subscribe,deps.probeMs??1000)?'default':'kqueue';})();
  const watch:typeof watcher.subscribe=async(path,callback,options)=>{
    await select();
    if(backend!=='kqueue')return subscribe(path,callback,options);
    budget??=descriptorBudget();const count=await entries(path,options?.ignore||[],budget-used);
    if(used+count>budget)throw new WorkbenchError('watcher_resource_budget','Native watcher resource budget exceeded');
    used+=count;
    try{
      const owner=await subscribe(path,callback,{...options,backend:'kqueue'});let closing:Promise<void>|undefined;
      return{unsubscribe:()=>closing||=(async()=>{await owner.unsubscribe();used-=count;})()};
    }catch(error){used-=count;throw error;}
  };
  return{subscribe:watch,health:()=>({backend:backend||'probing',fallback:backend==='kqueue',reservedEntries:used,...(budget===undefined?{}:{entryBudget:budget})})};
}
export const nativeWatcher=createNativeWatcher();
