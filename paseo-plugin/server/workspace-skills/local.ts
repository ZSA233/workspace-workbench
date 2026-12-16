import { join } from 'node:path';
import type { z } from 'zod';
import type { localSkillsRpc, LocalSkill } from '../../shared/local-skills.ts';
import type { SkillInstallation } from '../../shared/workspace-skills.ts';
import { resolveProject, type ProjectRoute } from '../projects.ts';
import { SkillInstallations } from './installations.ts';
import { bundledIds, packageManifest } from './packages.ts';
import { ProjectSkills, registeredSkillRoots } from './project.ts';

type Request = z.infer<typeof localSkillsRpc.input>;
const standalone = () => bundledIds.map(packageManifest).filter(item=>item.runtime==='standalone');

function owned(row:SkillInstallation,project:ProjectSkills){
  return row.inheritedFrom===project.route.configPath && row.instanceKey===project.owner.instanceKey;
}

// v0.53.0 wrote individual, non-inherited records. A listing or plugin upgrade
// never broadens their scope. Retire verified copies only after an explicit action.
function legacy(store:SkillInstallations,project:ProjectSkills,id:string){
  return store.records(id).filter(row=>!row.inheritedFrom && row.cwd!==project.area &&
    Object.keys(row.files).length && project.belongs(row.cwd));
}

export async function manageLocalSkills(input:Request):Promise<LocalSkill[]> {
  const route=resolveProject(input);
  const project=new ProjectSkills(route);
  const store=new SkillInstallations(route.stateRoot);
  const manifests=standalone();
  if(input.action!=='project.list'){
    const manifest=manifests.find(item=>item.id===input.packageId);
    if(!manifest)throw Error('skill_package_unavailable');
    if(!project.belongs(project.area))throw Error('skill_project_scope_denied');
    const copies=input.action==='project.install' ? legacy(store,project,manifest.id) : [];
    const roots=copies.length ? await registeredSkillRoots(route).catch(()=>[]) : [];
    const prior=store.read(project.area,manifest.id);
    if((prior?.revision??0)!==input.revision)throw Error('skill_project_revision_conflict');
    if(prior && !owned(prior,project))throw Error('skill_user_file_conflict');
    if(input.action==='project.install'){
      store.install(project.owner,manifest.id,prior?.revision);
    }else{
      if(!prior?.enabled)throw Error('skill_not_installed');
      store.disable(project.area,manifest.id,prior.revision);
    }
    for(const copy of copies){
      if(!project.belongs(copy.cwd) || !roots.some(root=>root.cwd===copy.cwd && root.workspaceId===copy.workspaceId &&
        root.instanceKey===copy.instanceKey))continue;
      try { store.remove(copy.cwd,manifest.id,copy.revision); }
      catch { /* Retained journals are reported below. */ }
    }
  }
  return manifests.map(({id,name,version,description})=>{
    const row=store.read(project.area,id);
    const installed=!!row?.enabled && owned(row,project);
    return {id,name,version,description,area:project.area,revision:row?.revision??0,installed,
      installedVersion:row?.version,modified:!!row && (!owned(row,project)||store.integrity(row)==='modified'),
      legacyCopies:legacy(store,project,id).length};
  });
}

// Independent Git roots may hide the ancestor catalog. Supply only the shared
// instruction path, before any optional Workbench MCP or credential handling.
export function localSkillInstructions(route:ProjectRoute,cwd:string):string[]{
  const project=new ProjectSkills(route);
  if(!project.belongs(cwd))return [];
  const store=new SkillInstallations(route.stateRoot);
  return standalone().flatMap(({id,name})=>{
    const row=store.read(project.area,id);
    if(!row?.enabled || !owned(row,project) || store.integrity(row)!=='intact')return [];
    const path=join(store.location(project.area,id),'SKILL.md');
    return ['项目共享 Skill '+id+'（'+name+'）。需要时先读取 '+JSON.stringify(path)+'，在当前会话的实际工作目录按其中说明调用。'];
  });
}
