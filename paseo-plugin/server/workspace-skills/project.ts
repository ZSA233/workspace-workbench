import { basename,dirname,join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { existsSync,readFileSync,writeFileSync,renameSync,mkdirSync,realpathSync } from '../io/fs.ts';
import type { SkillConfiguration,SkillInstallation,SkillTarget } from '../../shared/workspace-skills.ts';
import { resolveProject,type ProjectRoute } from '../projects.ts';
import { queryObserver } from '../observer.ts';
import { withProject } from '../projects.ts';
import { SkillInstallations,within,hash } from './installations.ts';
import { skillPackage } from './packages.ts';
export type ProjectSkillPolicy={revision:number;enabled:boolean;configuration?:SkillConfiguration};
export class ProjectSkills{
 readonly route:ProjectRoute;
 constructor(route:ProjectRoute){this.route=route;}
 get file(){return join(this.route.stateRoot,'workspace-skills','project-dingtalk.json');}
 get area(){const parent=dirname(this.route.configPath);return basename(parent)==='.workspace-workbench'?dirname(parent):parent;}
 get owner(){
  const key='project:'+hash(this.route.configPath);
  return {cwd:this.area,workspaceId:key,workspaceName:this.route.displayName,instanceKey:key,inheritedFrom:this.route.configPath};
 }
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
 /** A package belongs to the project area, including when that area is not Git. */
 provision(target?:SkillTarget,id='dingtalk-resources'){
  if(!this.belongs(target?.cwd||this.area))throw Error('skill_project_scope_denied');
  const policy=this.read();if(!policy.enabled)return null;
  const store=new SkillInstallations(this.route.stateRoot),old=store.read(this.area,id),bundle=skillPackage(id);
  if(old&&old.inheritedFrom!==this.route.configPath)throw Error('skill_user_file_conflict');
  const owner=old||{cwd:this.area,workspaceId:'project:'+hash(this.route.configPath),workspaceName:this.route.displayName,instanceKey:'project:'+hash(this.route.configPath)};
  let row=old;
  if(!row||!row.enabled||row.version!==bundle.version||store.integrity(row)!=='intact')row=store.install(owner,id,row?.revision);
  if(row.inheritedFrom!==this.route.configPath){row={...row,inheritedFrom:this.route.configPath,revision:row.revision+1};store.save(row);}
  return this.effective(row);
 }
 /** Logical authorization retains the Workspace instance/cwd; files stay at area. */
 resolve(target:SkillTarget,id='dingtalk-resources'){
  if(!this.belongs(target.cwd))throw Error('skill_project_scope_denied');
  const store=new SkillInstallations(this.route.stateRoot);
  if(!this.read().revision)return this.effective(store.read(target.cwd,id));
  const local=target.cwd===this.area?null:store.read(target.cwd,id);
  if(local?.inheritedFrom===this.route.configPath&&Object.keys(local.files).length)return {...this.effective(local)!,enabled:false};
  const root=this.effective(store.read(this.area,id));
  return root?{...root,...target,packageCwd:this.area}:null;
 }
 /** Retire only this project's journaled copies. Hash/symlink checks preserve edits. */
 retireCopies(id='dingtalk-resources'){
  const store=new SkillInstallations(this.route.stateRoot),removed:string[]=[],retained:string[]=[];let attempted=false;
  for(const row of store.inherited(this.route.configPath,id)){
   if(row.cwd===this.area)continue;
   if(!this.belongs(row.cwd)){retained.push(row.cwd);continue;}
   if(!row.enabled&&row.retained?.length){retained.push(row.cwd);continue;}
   attempted=true;
   try{const result=store.remove(row.cwd,id,row.revision);(result?retained:removed).push(row.cwd);}catch{retained.push(row.cwd);}
  }
  if(attempted){
   const directory=join(store.root,'migrations');mkdirSync(directory,{recursive:true,mode:0o700});
   writeFileSync(join(directory,Date.now()+'-'+randomUUID()+'.json'),JSON.stringify({kind:'project-root-skill',projectConfig:this.route.configPath,location:store.location(this.area,id),removed,retained}),{mode:0o600,flag:'wx'});
  }
  return {removed,retained};
 }
 prepare(){const row=this.provision();if(row)this.retireCopies();return row;}
 instructions(){
  const path=join(this.area,'.agents','skills','dingtalk-resources','SKILL.md');
  return `<!-- workbench:project-skill:${hash(this.route.configPath)} -->\n工作区域共享 dingtalk-resources Skill 可读取和下载钉钉资料，上传原件，同步或追加在线正文，管理文件夹或申请访问权限。需要在文档正文插入可下载附件或随 Markdown 交付脚本、ZIP 时，先核对该技能的 documents.attach 能力。\n需要这项能力时先读取 ${JSON.stringify(path)}，再按其中说明操作。子仓和新 Workspace 共用这一个 Skill。运行技能脚本时保持当前会话的实际工作目录。`;
 }
}

/** Bind registered Workspace identity without writing anything into its checkout. */
export async function prepareProjectSkill(route:ProjectRoute,cwd:string){
 const project=new ProjectSkills(route);if(!project.read().enabled||!project.belongs(cwd))return;
 const target = await projectSkillTarget(route, cwd);
 if (!target) return;
 project.prepare();
 return project.resolve(target);
}

export async function projectSkillTarget(route: ProjectRoute, cwd: string): Promise<SkillTarget | undefined> {
 if(!new ProjectSkills(route).belongs(cwd))return;
 const response=await withProject({projectConfig:route.configPath},()=>queryObserver({method:'workspace.skill-targets',params:{}}));
 if(!response.ok)throw Error('skill_targets_unavailable');
 const rows=(response.result as {items:Array<{workspaceId:string;workspaceName:string;instanceKey:string;roots:string[]}>}).items;
 const candidates=rows.flatMap(row=>row.roots.flatMap(root=>{try{return within(realpathSync(root),cwd)?[{...row,cwd,root}]:[];}catch{return [];}})).sort((a,b)=>b.root.length-a.root.length);
 return candidates[0];
}

export async function registeredSkillRoots(route:ProjectRoute){
  const response=await withProject({projectConfig:route.configPath},()=>queryObserver({method:'workspace.skill-targets',params:{}}));
  if(!response.ok)throw Error(response.error?.message||'skill_targets_unavailable');
  const rows=(response.result as {items:Array<Omit<SkillTarget,'cwd'> & {roots:string[]}>}).items;
  if(!Array.isArray(rows))throw Error('skill_targets_contract_invalid');
  const project=new ProjectSkills(route);
  return rows.flatMap(({roots,...target})=>[...new Set(roots.flatMap(root=>{
    try{return [realpathSync(root)];}catch{return [];}
  }))].filter(cwd=>project.belongs(cwd)).map(cwd=>({...target,cwd})));
}
