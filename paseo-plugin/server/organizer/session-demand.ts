import {randomUUID} from 'node:crypto';
import type {OrganizerJob} from '../../shared/organizer.ts';

type Entry={abort:AbortController;owners:Set<string>;promise:Promise<OrganizerJob>;jobId?:string;cancel(id:string):void};
/** Focus consumers share one check. Leaving cancels unneeded work, never a manual job. */
export class SessionDemand {
 private entries=new Map<string,Entry>();
 private pending=new Set<Promise<unknown>>();
 request(key:string,owner:string|undefined,active:boolean,work:(signal:AbortSignal)=>Promise<OrganizerJob>,completion:(id:string)=>Promise<void>|undefined,cancel:(id:string)=>void):Promise<OrganizerJob|undefined>{
  const old=this.entries.get(key);
  if(!active){if(owner&&old){old.owners.delete(owner);if(!old.owners.size){old.abort.abort();if(old.jobId)old.cancel(old.jobId);this.entries.delete(key);}}return Promise.resolve(undefined);}
  const id=owner||randomUUID();
  if(old&&!old.abort.signal.aborted){old.owners.add(id);return old.promise;}
  const entry:Entry={abort:new AbortController(),owners:new Set([id]),promise:undefined as unknown as Promise<OrganizerJob>,cancel};
  const finish=()=>{if(this.entries.get(key)===entry)this.entries.delete(key);};
  entry.promise=Promise.resolve().then(()=>work(entry.abort.signal)).then(job=>{
   entry.jobId=job.id;if(entry.abort.signal.aborted)entry.cancel(job.id);const done=completion(job.id);
   if(done){const held=done.finally(finish);this.pending.add(held);void held.finally(()=>this.pending.delete(held)).catch(()=>{});}else finish();
   return job;
  },error=>{finish();throw error;});
  this.entries.set(key,entry);this.pending.add(entry.promise);void entry.promise.finally(()=>this.pending.delete(entry.promise)).catch(()=>{});
  return entry.promise;
 }
 async close(){for(const entry of this.entries.values()){entry.abort.abort();if(entry.jobId)entry.cancel(entry.jobId);}this.entries.clear();await Promise.allSettled([...this.pending]);}
}
