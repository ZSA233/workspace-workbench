import { ioContext,ioReuse,withIo } from "../io/context.ts";
import type {Observation} from './observation.ts';
import {organizerFacts} from './organizer-facts.ts';
import {workspaceInstanceKey} from '../../shared/workspace-lineage.ts';
import {awaitSharedRead,checkReadActive} from './read-cancellation.ts';
import {hash,stable,WorkbenchError,type Json} from './storage.ts';
import {Git,withBackgroundGit} from './git.ts';

/** A real foreground/selection demand, shared with every consumer of that scope.
 * No timer, project warming, remote fetch or model call is owned here. */
export class RepositoryDemand {
  private flights=new Map<string,{promise:Promise<Json>;abort:AbortController;consumers:number;io?:ReturnType<typeof ioContext>}>();
  private recent=new Map<string,{at:number;value:Json}>();
  private refs=new Map<string,{at:number;value:Promise<string>;pending:boolean;intent:number}>();
  private intent=0;
  private abort=new AbortController();
  private observation:Observation;
  private clock:()=>number;
  constructor(observation:Observation,clock=Date.now){this.observation=observation;this.clock=clock;}
  async read(ids:string[],signal?:AbortSignal,refs=true,force=false){
    ids=[...new Set(ids)];const intent=++this.intent,issues:Json[]=[];let index=0;
    await Promise.all(Array.from({length:Math.min(2,ids.length)},async()=>{while(index<ids.length){
      checkReadActive(signal);const id=ids[index++];
      try{await withIo(undefined,{workspace:id},()=>this.workspace(id,signal,refs,force,intent));}catch(error){checkReadActive(signal);issues.push({workspaceId:id,code:(error as {code?:string}).code||'observation_unavailable'});}
    }}));
    return {...this.observation.scheduler.versions(ids),observation:{state:issues.length?'partial':'ready',issues}};
  }
  private async workspace(id:string,signal:AbortSignal|undefined,refs:boolean,force:boolean,intent:number){
    const o=this.observation,w=await awaitSharedRead(()=>o.workspaces.observationRecords.request('get',{workspaceId:id},true),signal);
    const scope=stable([workspaceInstanceKey(w),o.cache.workspaceEpoch(id),w.repositories.map((r:Json)=>[r.id,r.worktreePath,r.sourcePath,r.baseSha]),w.usage]),key=scope+':'+refs;
    const active=this.flights.get(key)||(!refs?this.flights.get(scope+':true'):undefined);if(active&&!active.abort.signal.aborted){ioReuse('git','repository demand','joined',active.io);return this.consume(active,signal);}
    const previous=this.recent.get(key)||(!refs?this.recent.get(scope+':true'):undefined);if(!force&&previous&&this.clock()-previous.at<1500){ioReuse('git','repository demand','reused');return previous.value;}
    const abort=new AbortController(),onClose=()=>abort.abort();this.abort.signal.addEventListener('abort',onClose,{once:true});if(this.abort.signal.aborted)abort.abort();
    const entry={abort,consumers:0,io:ioContext(),promise:undefined as unknown as Promise<Json>};
    const flight=this.observe(w,abort.signal,refs,force,intent).then(value=>{
      this.recent.delete(key);this.recent.set(key,{at:this.clock(),value});while(this.recent.size>256)this.recent.delete(this.recent.keys().next().value!);return value;
    }).finally(()=>{this.abort.signal.removeEventListener('abort',onClose);if(this.flights.get(key)===entry)this.flights.delete(key);});
    entry.promise=flight;this.flights.set(key,entry);return this.consume(entry,signal);
  }
  private async consume(entry:{promise:Promise<Json>;abort:AbortController;consumers:number},signal?:AbortSignal){
    entry.consumers++;try{return await awaitSharedRead(()=>entry.promise,signal);}finally{if(--entry.consumers===0)entry.abort.abort();}
  }
  private async observe(w:Json,signal:AbortSignal,refs:boolean,force:boolean,intent:number){
    const o=this.observation,epoch=o.cache.workspaceEpoch(w.id),fact=(await organizerFacts(o,[w],{},signal,force?'force':true))[w.id];
    for(const r of fact.repositories){
      if(r.error)throw Error(r.error);
      await o.scheduler.track(w.id,r.path);
      checkReadActive(signal);
      if(epoch!==o.cache.workspaceEpoch(w.id))throw new WorkbenchError('observation_superseded','Workspace changed during demand');
      let refToken:string|undefined;
      if(refs){
        let cached=this.refs.get(r.commonDir);
        if(!cached||this.clock()-cached.at>=1500||force&&!cached.pending&&cached.intent!==intent){
          const value=withBackgroundGit(()=>new Git(r.path,o.workspaces.config.gitTimeout,Date.now()+o.workspaces.config.gitTimeout,this.abort.signal).text(['for-each-ref','--format=%(refname)%00%(objectname)'])).then(hash);
          cached={at:this.clock(),value,pending:true,intent};this.refs.delete(r.commonDir);this.refs.set(r.commonDir,cached);while(this.refs.size>256)this.refs.delete(this.refs.keys().next().value!);
          const owned=cached;void value.then(()=>{owned.pending=false;},()=>{if(this.refs.get(r.commonDir)===owned)this.refs.delete(r.commonDir);});
        }
        refToken=await awaitSharedRead(()=>cached!.value,signal);
      }
      // Uninspected dirty paths cannot prove content is unchanged. Conservatively
      // invalidate working content once on that demand, without walking the tree.
      const working=hash(stable([r.statusRows,r.working,r.statusRows.length>80?this.clock():null]));
      o.scheduler.sourceObserved(r.path,hash(stable([r.head,r.baseSha])),working,refToken);
      const repo=w.repositories.find((row:Json)=>row.id===r.repositoryId);
      o.status.adopt(w.id,r.path,r.statusRows,repo?.role==='gitlink-root',workspaceInstanceKey(w as Json&{id:string}));
    }
    return fact;
  }
  async close(){this.abort.abort();await Promise.allSettled([...this.flights.values()].map(f=>f.promise));}
}
