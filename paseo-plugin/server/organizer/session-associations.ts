import type {PaseoAgent} from '@getpaseo/client';
import type {OrganizerTarget,SessionAssociations} from '../../shared/organizer.ts';
import type {AgentBinding} from '../legacy-session-links.ts';
import {historicalMaterial} from './retained-material.ts';
import {organizerHash,type OrganizerLedger} from './storage.ts';
import {readWorkspaceUsage,type WorkspaceUsage} from '../../shared/workspace-usage.ts';

export type AssociationWorkspace = {id:string;instanceKey:string;historyOnly?:boolean;managed?:boolean;state?:string;displayName?:string;createdAt?:string;updatedAt?:string;latestCommitAt?:string|null;repositoryCount?:number;taskBrief?:string;usage?:WorkspaceUsage;creator?:{agentId?:string}};
export function eligibleAssociationWorkspaces(rows:AssociationWorkspace[]) {
  return rows.filter(row=>row.managed&&row.id!=='main'&&typeof row.instanceKey==='string'&&!['record_invalid','removed','deletion_pending'].includes(row.state||''));
}

/** A missing record may only contribute the session's existing committed
 * history. It cannot introduce a creator, a checkout, or a new requirement. */
export function savedHistory(ledger:OrganizerLedger,target?:OrganizerTarget):AssociationWorkspace[] {
  const result:AssociationWorkspace[]=[];
  for(const [key,link] of Object.entries(target?.workspaceLinks||{})){
    const saved=ledger.workspaces[key],m=saved?.material;
    if(!m||m.instance!==key||m.workspaceId!==link.workspaceId||!m.committedFingerprint||
       !m.evidence.some(e=>e.kind==='commit')||!m.repositories.some(r=>r.head&&r.baseSha))continue;
    result.push({id:m.workspaceId,instanceKey:key,managed:true,state:'removed',historyOnly:true,
      displayName:m.name,createdAt:m.createdAt,updatedAt:saved.retired?.at,usage:m.usage,repositoryCount:m.repositories.length});
  }
  // Reused IDs have no unambiguous Git source once both records are gone.
  const seen=new Set<string>(),ambiguous=new Set<string>();
  for(const row of result){if(seen.has(row.id))ambiguous.add(row.id);seen.add(row.id);}
  return result.filter(row=>!ambiguous.has(row.id));
}

export function withMissingHistory(rows:AssociationWorkspace[],history:AssociationWorkspace[],missing?:string[]) {
  if(!history.length)return rows;
  const present=new Set(rows.map(row=>row.id)),absent=missing&&new Set(missing);
  return rows.concat(history.filter(row=>!present.has(row.id)&&(!absent||absent.has(row.id))));
}

export function associationRoster(rows:AssociationWorkspace[],target?:OrganizerTarget) {
  const active=eligibleAssociationWorkspaces(rows);
  if(!target)return active;
  const retired=rows.filter(row=>{
    if(!row.managed||row.id==='main'||row.state!=='removed'||!row.instanceKey)return false;
    const link=target.workspaceLinks?.[row.instanceKey];
    return link ? link.workspaceId===row.id : !target.workspaceLinks&&target.workspaceKeys.includes(row.instanceKey);
  });
  return active.concat(retired);
}

/** A verified association belongs to a native session and a Workspace instance,
 * not to the changing activity, cwd or archive state of an execution Agent. */
export function syncSessionAssociations(ledger:OrganizerLedger,target:OrganizerTarget,rows:AssociationWorkspace[],agents:Map<string,PaseoAgent>,bindings:AgentBinding[]) {
  const eligible=associationRoster(rows,target),links=target.workspaceLinks||{};
  // Older ledgers already contain verified explicit associations. Freeze those
  // identities once; never recover links by matching a directory or a name.
  if(!target.workspaceLinks)for(const key of target.workspaceKeys){
    const row=eligible.find(row=>row.instanceKey===key),saved=ledger.workspaces[key];
    if(row&&saved?.material.workspaceId===row.id)links[key]={workspaceId:row.id,source:'automatic',included:true,at:new Date().toISOString()};
  }
  for(const row of eligible){
    if(row.state==='removed'||links[row.instanceKey])continue;
    const ids=new Set([row.creator?.agentId,...bindings.filter(binding=>binding.workspaceId===row.id).map(binding=>binding.agentId)].filter(Boolean));
    const verified=[...ids].some(id=>{
      const agent=agents.get(id!),binding=bindings.find(binding=>binding.workspaceId===row.id&&binding.agentId===id);
      return agent?.workspaceId===target.id&&(!binding||binding.cwd===agent.cwd&&binding.paseoWorkspaceId===target.id);
    });
    if(verified)links[row.instanceKey]={workspaceId:row.id,source:'automatic',included:true,at:new Date().toISOString()};
  }
  target.workspaceLinks=links;
  const linked=eligible.filter(row=>links[row.instanceKey]?.included&&links[row.instanceKey].workspaceId===row.id);
  target.workspaceKeys=linked.map(row=>row.instanceKey);
  // Manually linked Workspaces need the current native session's conversation,
  // even when their original creator belonged to a different session.
  target.agentIds=[...agents.values()].filter(agent=>agent.workspaceId===target.id).map(agent=>agent.id);
  const required=new Map(linked.map(row=>[row.instanceKey,row]));
  const pending=[...linked];for(let i=0;i<pending.length&&i<eligible.length;i++)for(const ref of readWorkspaceUsage(pending[i].usage)?.requirements||[]){const source=eligible.find(r=>r.id===ref.id&&r.instanceKey===ref.instanceKey&&r.state==='active');if(source&&!required.has(source.instanceKey)){required.set(source.instanceKey,source);pending.push(source);}else if(!source&&ledger.workspaces[ref.instanceKey])ledger.workspaces[ref.instanceKey].material.sourceAvailable=false;}
  // Reading an explicit requirement source never adds it to session associations,
  // execution scopes or review sets. Its identity must still match the saved instance.
  for(const row of required.values()){
    if(!ledger.workspaces[row.instanceKey])ledger.workspaces[row.instanceKey]={key:row.instanceKey,title:row.displayName||row.id,brief:'',items:[],material:{workspaceId:row.id,instance:row.instanceKey,name:row.displayName||row.id,createdAt:row.createdAt||'',activityAt:row.createdAt||'',latestCommitAt:row.latestCommitAt||null,taskBrief:row.taskBrief||'',fingerprint:'',evidence:[],repositories:[],state:'unknown',complete:false}};
    const analysis=ledger.workspaces[row.instanceKey],material=analysis.material;
    if(row.state==='removed'){
      if(!analysis.retired||!!analysis.retired.historyOnly!==!!row.historyOnly){
        delete analysis.materialCache;
        analysis.retired={};
      }
      if(row.historyOnly&&!analysis.retired.historyOnly){
        analysis.material=historicalMaterial(analysis,material.scopeKey||'');
        delete analysis.workingActivityAt;
        analysis.retired.snapshotOnly=true;
      }
      analysis.retired={...analysis.retired,at:row.updatedAt||analysis.retired.at,historyOnly:!!row.historyOnly};
      // A lifecycle change alone does not invalidate a committed preview.
      delete analysis.material.sourceAvailable;
    }else{
      if(analysis.retired)delete analysis.materialCache;
      delete analysis.retired;
      material.sourceAvailable=true;
    }
    if(row.usage)analysis.material.usage=row.usage;else delete analysis.material.usage;
  }
  return linked;
}

export function sessionAssociations(ledger:OrganizerLedger,target:OrganizerTarget,rows:AssociationWorkspace[]):SessionAssociations {
  const workspaces=associationRoster(rows,target).map(row=>({key:row.instanceKey,id:row.id,name:row.displayName||row.id,title:ledger.workspaces[row.instanceKey]?.digest?.title,linked:target.workspaceKeys.includes(row.instanceKey),...(row.state==='removed'?{retired:true,historyOnly:!!row.historyOnly}:{}),source:target.workspaceLinks?.[row.instanceKey]?.source}));
  // Model progress and title edits do not invalidate a selection dialog. A scope
  // edit or a replaced Workspace instance does.
  return {targetId:target.id,title:target.currentTitle,revision:organizerHash([target.id,target.workspaceLinks,workspaces.map(row=>[row.key,row.id,row.historyOnly?'history':row.retired?'removed':'active']).sort((a,b)=>a[0].localeCompare(b[0]))]),workspaces};
}
