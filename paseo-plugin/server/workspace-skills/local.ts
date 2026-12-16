import type { z } from 'zod';
import type { localSkillsRpc, LocalSkill } from '../../shared/local-skills.ts';
import type { SkillTarget } from '../../shared/workspace-skills.ts';
import { resolveProject } from '../projects.ts';
import { SkillInstallations, within } from './installations.ts';
import { bundledIds, packageManifest } from './packages.ts';
import { registeredSkillRoots } from './project.ts';

type Request = z.infer<typeof localSkillsRpc.input>;

// File distribution is independent of live Agents, credentials and service availability.
export async function manageLocalSkills(input:Request) {
  const route=resolveProject(input);
  const roots=await registeredSkillRoots(route);
  const eligible=roots.filter(item=>!within(item.cwd,route.treesRoot) &&
    !roots.some(other=>other.workspaceId!==item.workspaceId && within(item.cwd,other.cwd)));
  return localPackages(input,new SkillInstallations(route.stateRoot),eligible);
}

export function localPackages(input:Request,store:SkillInstallations,targets:SkillTarget[]):LocalSkill[]{
  const manifests=bundledIds.map(packageManifest).filter(item=>item.runtime==='standalone');
  if(input.action!=='list'){
    const manifest=manifests.find(item=>item.id===input.packageId);
    if(!manifest)throw Error('skill_package_unavailable');
    const target=targets.find(item=>item.cwd===input.cwd && item.workspaceId===input.workspaceId && item.instanceKey===input.instanceKey);
    if(!target)throw Error('skill_target_unavailable_or_shared_parent');
    const prior=store.read(target.cwd,manifest.id);
    if(prior && prior.instanceKey!==target.instanceKey)throw Error('skill_workspace_replaced');
    if(prior?.revision!==input.revision)throw Error('skill_revision_conflict');
    if(input.action==='install')store.install(target,manifest.id,input.revision);
    else if(prior)store.remove(target.cwd,manifest.id,prior.revision);
  }
  return manifests.map(({id,name,version,description})=>({
    id,name,version,description,
    targets:targets.map(target=>{
      const row=store.read(target.cwd,id);
      return {...target,revision:row?.revision,installed:!!row?.enabled,version:row?.version,
        modified:!!row&&(row.instanceKey!==target.instanceKey||store.integrity(row)==='modified')};
    }),
  }));
}
