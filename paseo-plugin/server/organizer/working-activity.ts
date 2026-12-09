import type {WorkspaceAnalysis} from '../../shared/organizer.ts';

/** Reuse already-read Git facts. This is the file's mtime, never check time.
 * Keeping it outside material.activityAt leaves committed-title input unchanged. */
export function updateWorkingActivity(analysis:WorkspaceAnalysis,fact:any):void {
  if(!fact?.ready||!Array.isArray(fact.repositories))return;
  const dirty=fact.repositories.filter((repo:any)=>repo?.dirty===true);
  if(!dirty.length){delete analysis.workingActivityAt;return;}
  // Older backends can report dirty without file metadata. Keep the last proof.
  if(!dirty.some((repo:any)=>Array.isArray(repo.working)))return;
  let latest=-Infinity;
  for(const repo of dirty)for(const entry of Array.isArray(repo.working)?repo.working:[]){
    const value=Array.isArray(entry)?entry[3]:undefined;
    if(typeof value==='number'&&Number.isFinite(new Date(value).getTime()))latest=Math.max(latest,value);
  }
  if(Number.isFinite(latest))analysis.workingActivityAt=new Date(latest).toISOString();
  else delete analysis.workingActivityAt;
}
