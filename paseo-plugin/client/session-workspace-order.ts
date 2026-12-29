import type {SessionAssociations,WorkspaceAnalysis} from '../shared/organizer.ts';
import {sortWorkspacesForAttention,workspaceChangeTime,type WorkspaceSummary} from './model.ts';

export function selectableInstance(workspace: WorkspaceSummary | undefined, key: string) {
  return workspace?.instanceKey === key && workspace.state === 'active';
}

export type SessionWorkspaceRow = WorkspaceSummary & {
  analysis: WorkspaceAnalysis;
  inRoster: boolean;
  needsVerification: boolean;
  changedAt: string | null;
};
/** The scoped organizer lookup can see a new checkout before the selector's
 * last good project list does. Refresh only for a real membership discrepancy. */
export function associationRosterChanged(view:SessionAssociations,roster:readonly WorkspaceSummary[]) {
  const byId=new Map(roster.map(row=>[row.id,row]));
  return view.workspaces.some(item=>{
    if(!item.linked)return false;
    const row=byId.get(item.id);
    if(!row)return !item.retired;
    return row.instanceKey!==item.key || (row.state==='removed')!==!!item.retired;
  });
}

/** Ordering/progress changes are not association changes and must not renew demand. */
export function sessionRosterStamp(roster: readonly WorkspaceSummary[]): string {
  return JSON.stringify(roster.map(row=>[row.id,row.instanceKey||'',row.state==='removed'?'removed':''])
    .sort(([a,ak],[b,bk])=>a.localeCompare(b)||ak.localeCompare(bk)));
}

/** Association instances own their analysis; a reused ID must not borrow it.
 * The roster may lag discovery, so saved creation/activity is still usable. */
export function sessionWorkspaceRows(
  keys: readonly string[], analyses: readonly WorkspaceAnalysis[], roster: readonly WorkspaceSummary[],
): SessionWorkspaceRow[] {
  const saved=new Map(analyses.map(row=>[row.key,row]));
  const current=new Map(roster.map(row=>[row.id,row]));
  const rows:SessionWorkspaceRow[]=[];
  for(const key of new Set(keys)){
    const analysis=saved.get(key);
    if(!analysis)continue;
    const material=analysis.material,workspace=current.get(material.workspaceId);
    if(material.instance && material.instance!==key)continue;
    if(workspace?.instanceKey && workspace.instanceKey!==key)continue;
    const needsVerification=!material.fingerprint||material.state==='unknown'||material.sourceAvailable===false;
    const dirty=material.repositories.some(r=>r.dirty);
    const row:SessionWorkspaceRow={
      description:'',state:'active',repositoryCount:material.repositories.length,
      dirtyRepositoryCount:needsVerification?null:material.repositories.filter(r=>r.dirty).length,
      dirty:needsVerification?null:dirty,unpushed:null,blockerCount:0,claim:null,
      ...workspace,id:material.workspaceId,instanceKey:key,displayName:material.name,
      createdAt:workspace?.createdAt||material.createdAt,
      latestCommitAt:workspace?.latestCommitState==='ready' ? workspace.latestCommitAt??null : workspace?.latestCommitAt||material.latestCommitAt||null,
      ...(analysis.retired?{state:'removed'}:{}),
      analysis,inRoster:selectableInstance(workspace,key),needsVerification,changedAt:null,
    };
    const changed=workspaceChangeTime(row,material.activityAt,dirty?analysis.workingActivityAt:undefined);
    row.changedAt=changed===null?null:new Date(changed).toISOString();
    rows.push(row);
  }
  const live=rows.filter(row=>row.state!=='removed'),history=rows.filter(row=>row.state==='removed');
  history.sort((a,b)=>(Date.parse(b.analysis.retired?.at||'')||0)-(Date.parse(a.analysis.retired?.at||'')||0));
  return [...sortWorkspacesForAttention(live,row=>({unverified:row.needsVerification,activityAt:row.changedAt})),...history];
}

/** Filtering a long conversation changes only its visible rows. Ordering,
 * selected instances and the set used for preview and delivery stay intact. */
export function filterSessionWorkspaces(rows: readonly SessionWorkspaceRow[], query: string) {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return rows;
  return rows.filter(({ id, analysis }) => {
    const { material, digest, manual, title } = analysis;
    return [id, material.name, manual ? title : digest?.title].some(value => value?.toLocaleLowerCase().includes(needle));
  });
}
