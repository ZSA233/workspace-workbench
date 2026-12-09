import { basename,dirname,join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { existsSync,readFileSync,writeFileSync,renameSync,mkdirSync,realpathSync } from '../io/fs.ts';
import type { SkillConfiguration,SkillInstallation,SkillTarget } from '../../shared/workspace-skills.ts';
import { resolveProject,type ProjectRoute } from '../projects.ts';
import { queryObserver } from '../observer.ts';
import { withProject } from '../projects.ts';
import { SkillInstallations,within } from './installations.ts';
import { skillPackage } from './packages.ts';
export type ProjectSkillPolicy={revision:number;enabled:boolean;configuration?:SkillConfiguration};
export class ProjectSkills{
 readonly route:ProjectRoute;
 constructor(route:ProjectRoute){this.route=route;}
 get file(){return join(this.route.stateRoot,'workspace-skills','project-dingtalk.json');}
 get area(){const parent=dirname(this.route.configPath);return basename(parent)==='.workspace-workbench'?dirname(parent):parent;}
 read():ProjectSkillPolicy{return existsSync(this.file)?JSON.parse(readFileSync(this.file,'utf8')):{revision:0,enabled:false};}
 save(revision:number|undefined,enabled:boolean,configuration?:SkillConfiguration){
  const old=this.read();if(old.revision!==(revision??0))throw Error('skill_project_revision_conflict');
  const row={...old,revision:old.revision+1,enabled,...(configuration?{configuration}:{})};
  mkdirSync(dirname(this.file),{recursive:true,mode:0o700});const temp=this.file+'.'+randomUUID();writeFileSync(temp,JSON.stringify(row),{mode:0o600});renameSync(temp,this.file);return row;
 }
 effective(row:SkillInstallation|null){
  const policy=this.read();
  if(!row)return row;
  if(!row.inheritedFrom)return policy.revision>0?{...row,enabled:false,projectRevision:policy.revision}:row;
  if(row.inheritedFrom!==this.route.configPath)return {...row,enabled:false};
  return {...row,enabled:row.enabled&&policy.enabled,configuration:policy.configuration,projectRevision:policy.revision};
 }
 belongs(cwd:string){
  try{return resolveProject({directory:cwd}).configPath===this.route.configPath;}catch{return false;}
 }
 provision(target:SkillTarget,id='dingtalk-resources'){
  if(!this.belongs(target.cwd))throw Error('skill_project_scope_denied');
  const policy=this.read();if(!policy.enabled)return null;
  const store=new SkillInstallations(this.route.stateRoot),old=store.read(target.cwd,id),bundle=skillPackage(id);
  if(old&&old.instanceKey!==target.instanceKey&&!old.inheritedFrom)throw Error('skill_workspace_replaced');
  let row=old;
  if(row&&row.instanceKey!==target.instanceKey){row={...row,...target,enabled:false,revision:row.revision+1};store.save(row);}
  if(!row||!row.enabled||row.version!==bundle.version||store.integrity(row)!=='intact')row=store.install(target,id,row?.revision);
  if(row.inheritedFrom!==this.route.configPath){row={...row,inheritedFrom:this.route.configPath,revision:row.revision+1};store.save(row);}
  return this.effective(row);
 }
}

/** Only registered Workspace roots may receive a projection at session-open. */
export async function prepareProjectSkill(route:ProjectRoute,cwd:string){
 const project=new ProjectSkills(route);if(!project.read().enabled||!project.belongs(cwd))return;
 const response=await withProject({projectConfig:route.configPath},()=>queryObserver({method:'workspace.skill-targets',params:{}}));
 if(!response.ok)throw Error('skill_targets_unavailable');
 const rows=(response.result as {items:Array<{workspaceId:string;workspaceName:string;instanceKey:string;roots:string[]}>}).items;
 const candidates=rows.flatMap(row=>row.roots.flatMap(root=>{try{return within(realpathSync(root),cwd)?[{...row,cwd,root}]:[];}catch{return [];}})).sort((a,b)=>b.root.length-a.root.length);
 const target=candidates[0];if(!target)return;
 project.provision(target);
}
