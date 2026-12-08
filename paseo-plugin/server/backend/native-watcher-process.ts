import {fork,type ChildProcess} from '../io/child-process.ts';
import type {AsyncSubscription,Options,SubscribeCallback} from '@parcel/watcher';
import {WorkbenchError} from './storage.ts';

type Pending={resolve():void;reject(error:Error):void;timer:ReturnType<typeof setTimeout>};
type Owner={child:ChildProcess;exit:Promise<void>;exited:boolean;sequence:number;pending:Map<number,Pending>;subscriptions:Map<string,SubscribeCallback>;openDescriptors?:number};
let owner:Owner|undefined,sequence=0;
const failure=(code='watcher_process_unavailable',message='Native watcher process unavailable')=>new WorkbenchError(code,message);

/** A read-only auxiliary process owns native kqueue descriptors. Git and the
 * project lease stay in the canonical backend; this process has neither a
 * project configuration nor a public transport. */
async function start():Promise<Owner>{
  if(owner&&!owner.exited){if(owner.child.connected)return owner;await owner.exit;return start();}
  const child=fork(new URL('./native-watcher-worker.ts',import.meta.url),[],{execArgv:['--experimental-strip-types'],stdio:['ignore','ignore','ignore','ipc']});
  let exited!:()=>void;
  const state:Owner={child,exit:new Promise(resolve=>{exited=resolve;}),exited:false,sequence:0,pending:new Map(),subscriptions:new Map()};owner=state;
  const failAll=(error:Error)=>{
    for(const p of state.pending.values()){clearTimeout(p.timer);p.reject(error);}state.pending.clear();
    const callbacks=[...state.subscriptions.values()];state.subscriptions.clear();for(const callback of callbacks)callback(error,[]);
  };
  child.on('message',(message:any)=>{
    if(owner!==state||state.exited)return;
    if(message.kind==='reply'){
      const p=state.pending.get(message.requestId);if(!p)return;state.pending.delete(message.requestId);clearTimeout(p.timer);
      if(message.error)p.reject(failure(message.error.code,message.error.message));else p.resolve();
    }else if(message.kind==='events'){
      const callback=state.subscriptions.get(message.watchId);if(callback)callback(message.error?failure(message.error.code,message.error.message):null,message.events||[]);
    }else if(message.kind==='descriptors')state.openDescriptors=message.count;
    else if(message.kind==='fatal'){failAll(failure(message.error?.code,message.error?.message));if(child.pid&&!state.exited)child.kill('SIGKILL');}
  });
  child.once('error',error=>{failAll(error);if(child.pid&&!state.exited)child.kill('SIGKILL');});
  const finished=()=>{if(state.exited)return;state.exited=true;if(owner===state)owner=undefined;exited();failAll(failure());};
  child.once('exit',finished);child.once('close',finished);
  return state;
}

function request(state:Owner,action:string,watchId:string,input:Record<string,unknown>={}):Promise<void>{
  if(state.exited)return action==='unsubscribe'?Promise.resolve():Promise.reject(failure());
  if(state.pending.size>=64)return Promise.reject(failure('watcher_busy','Native watcher admission queue is full'));
  const requestId=++state.sequence;
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{
      state.pending.delete(requestId);reject(failure('watcher_subscribe_timeout','Native watcher operation timed out'));
      if(state.child.pid&&!state.exited)state.child.kill('SIGKILL');
    },4000);timer.unref();
    state.pending.set(requestId,{resolve,reject,timer});
    state.child.send({requestId,action,watchId,...input},error=>{if(!error)return;const p=state.pending.get(requestId);if(!p)return;state.pending.delete(requestId);clearTimeout(p.timer);p.reject(error);if(state.child.pid&&!state.exited)state.child.kill('SIGKILL');});
  });
}
function retireIdle(state:Owner){
  if(state.subscriptions.size||state.pending.size||state.exited)return;
  if(state.child.connected)state.child.disconnect();
  // All owned subscriptions have acknowledged retirement. Native addon exit
  // hooks must not retain an idle helper or delay the next isolated generation.
  if(state.child.pid)state.child.kill('SIGKILL');
}

export async function isolatedKqueueSubscribe(path:string,callback:SubscribeCallback,options?:Options):Promise<AsyncSubscription>{
  const state=await start(),watchId=String(++sequence);state.subscriptions.set(watchId,callback);
  try{await request(state,'subscribe',watchId,{path,options});}
  catch(error){state.subscriptions.delete(watchId);retireIdle(state);throw error;}
  let closing:Promise<void>|undefined;
  return{unsubscribe:()=>closing||=(async()=>{
    state.subscriptions.delete(watchId);
    try{await request(state,'unsubscribe',watchId);}catch{if(state.child.pid&&!state.exited)state.child.kill('SIGKILL');await state.exit;}
    retireIdle(state);
  })()};
}
export function nativeWatcherProcessHealth(){return{pid:owner?.child.pid||null,subscriptions:owner?.subscriptions.size||0,...(owner?.openDescriptors===undefined?{}:{openDescriptors:owner.openDescriptors})};}
