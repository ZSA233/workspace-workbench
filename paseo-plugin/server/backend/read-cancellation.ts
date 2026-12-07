import {WorkbenchError} from './storage.ts';

export function checkReadActive(signal?:AbortSignal){
  if(signal?.aborted)throw new WorkbenchError('observer_cancelled','Observation read cancelled');
}

/** Detach a cancelled caller from shared metadata/status producers. Their
 * existing bounded owners remain responsible for execution and cleanup. */
export async function awaitSharedRead<T>(work:()=>Promise<T>,signal?:AbortSignal):Promise<T>{
  checkReadActive(signal);
  if(!signal)return work();
  let cancel=()=>{};
  try{return await Promise.race([
    Promise.resolve().then(()=>{checkReadActive(signal);return work();}),
    new Promise<never>((_,reject)=>{cancel=()=>reject(new WorkbenchError('observer_cancelled','Observation read cancelled'));signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)cancel();}),
  ]);}
  finally{signal.removeEventListener('abort',cancel);}
}
