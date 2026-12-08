import { randomUUID } from 'node:crypto';

const LIFETIME_MS=180000;
type ReadJob={owner:string;current:()=>void;controller:AbortController;timer:ReturnType<typeof setTimeout>;done:boolean;result?:unknown;error?:string};
/** Long service reads outlive one host RPC, with bounded ownership and retention. */
export class WorkspaceSkillReads {
  private jobs=new Map<string,ReadJob>();
  private active=0;
  private closed=false;
  start(owner:string,read:(signal:AbortSignal)=>Promise<unknown>,current:()=>void=()=>{}){
    if(this.closed)throw Error('skill_reads_closed');
    if(this.active>=4||this.jobs.size>=32)throw Error('skill_reads_busy');
    const id=randomUUID(),controller=new AbortController();
    const timer=setTimeout(()=>{controller.abort();this.jobs.delete(id);},LIFETIME_MS);timer.unref();
    const job:ReadJob={owner,current,controller,timer,done:false};this.jobs.set(id,job);this.active++;
    void Promise.resolve().then(()=>{if(controller.signal.aborted)throw Error('skill_read_cancelled');return read(controller.signal);}).then(result=>{job.result=result;},error=>{job.error=error instanceof Error?error.message:'skill_read_failed';}).finally(()=>{job.done=true;this.active--;});
    return {ok:true,pending:{id}};
  }
  poll(owner:string,id:unknown,cancel=false){
    if(typeof id!=='string')throw Error('skill_read_id_required');
    const job=this.jobs.get(id);if(!job||job.owner!==owner)throw Error('skill_read_outside_session');
    if(cancel){job.controller.abort();clearTimeout(job.timer);this.jobs.delete(id);return {ok:true,cancelled:true};}
    job.current();
    if(!job.done)return {ok:true,pending:{id}};
    if(job.error)throw Error(job.error);
    return {ok:true,result:job.result};
  }
  close(){this.closed=true;for(const job of this.jobs.values()){job.controller.abort();clearTimeout(job.timer);}this.jobs.clear();}
}
