import type {Observation} from './observation.ts';
import {canonicalAsync,hash,issue,stable,type Json} from './storage.ts';
import {workspaceInstanceKey} from '../../shared/workspace-lineage.ts';
import {organizerFacts} from './organizer-facts.ts';
import {checkReadActive,awaitSharedRead} from './read-cancellation.ts';

/** Register only the explicitly requested Workspace roots. Hot reads use the
 * existing source watches; they never enumerate commits or compare production. */
export async function organizerVersions(observation:Observation,params:Json,signal?:AbortSignal){
 const ids=[...new Set((Array.isArray(params.workspaceIds)?params.workspaceIds:[]).filter((id:unknown)=>typeof id==='string'))].slice(0,100) as string[];
 // The metadata worker admits 32 flights. Do not enqueue an entire project
 // roster at once, or one large session/project starves every other target.
 const records:Array<Json&{id:string}>=[],issues:Json[]=[];let next=0;
 await Promise.all(Array.from({length:Math.min(4,ids.length)},async()=>{
  while(next<ids.length){checkReadActive(signal);const index=next++,workspaceId=ids[index];try{records[index]=await awaitSharedRead(()=>observation.workspaces.observationRecords.request('get',{workspaceId},true),signal);}catch(error){checkReadActive(signal);issues.push({workspaceId,...issue(error)});}}
 }));
 const rows=records.filter(Boolean);
 if(params.factsOnly===true)return{facts:{...Object.fromEntries(issues.map(error=>[error.workspaceId,{ready:false,error}])),...await organizerFacts(observation,rows,params.productionBranches||{},signal)},issues,notesRevision:undefined};
 const roots=new Map<string,string[]>();await Promise.all(rows.map(async w=>{roots.set(w.id,await Promise.all(w.repositories.map((r:Json)=>canonicalAsync(r.worktreePath||r.sourcePath))));}));
 await Promise.all(rows.flatMap(w=>roots.get(w.id)!.map(path=>observation.scheduler.register(w.id,path))));
 const versions=observation.scheduler.versions(ids),materialTokens:Record<string,string>={};
 for(const w of rows){
  const paths=roots.get(w.id)!,ready=paths.length&&paths.every(path=>versions.repositories.some(r=>r.path===path&&r.sourceReady&&!r.sourcePending&&!r.issue));
  materialTokens[w.id]=ready?hash(stable([workspaceInstanceKey(w),w.taskBrief,w.description,w.taskKind,w.usage,w.displayName,w.repositories.map((r:Json)=>[r.id,r.repoPath,r.worktreePath,r.sourcePath,r.baseSha]),paths.map(path=>[path,versions.tokens[path+'#source']])])):'';
 }
 return{...versions,materialTokens,issues};
}
