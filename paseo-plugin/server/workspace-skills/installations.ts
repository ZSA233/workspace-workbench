import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from '../io/fs.ts';
import { dirname, join, relative, isAbsolute } from 'node:path';
import type { SkillConfiguration, SkillInstallation, SkillTarget } from '../../shared/workspace-skills.ts';
import { bundledIds, skillPackage, type SkillPackage } from './packages.ts';
export const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
export function within(root:string,path:string){const rel=relative(root,path);return rel===''||!rel.startsWith('..')&&!isAbsolute(rel);}
export class SkillInstallations {
  readonly root:string;
  constructor(root:string){this.root=join(root,'workspace-skills');}
  key(cwd:string,id:string){return hash(JSON.stringify([cwd,id]));}
  path(cwd:string,id:string){return join(this.root,this.key(cwd,id)+'.json');}
  location(cwd:string,id:string){if(!bundledIds.some(key=>key===id)&&!/^communications-[a-f0-9]{32}$/.test(id))throw Error('skill_package_unavailable');return join(cwd,'.agents','skills',id);}
  read(cwd:string,id:string):SkillInstallation|null {const path=this.path(cwd,id);if(!existsSync(path))return null;const row=JSON.parse(readFileSync(path,'utf8')) as SkillInstallation;if(row.cwd!==cwd||row.packageId!==id||!row.files)throw Error('skill_installation_invalid');return row;}
  save(row:SkillInstallation){mkdirSync(this.root,{recursive:true,mode:0o700});const path=this.path(row.cwd,row.packageId),temp=path+'.'+randomUUID();writeFileSync(temp,JSON.stringify(row),{mode:0o600});renameSync(temp,path);}
  /** Every managed path component must be a real directory, including during cleanup. */
  safe(cwd:string,id:string,path:string,create=false){
    const base=this.location(cwd,id),target=join(base,path);
    if(!within(base,target)||path==='')throw Error('skill_path_invalid');
    let cursor=realpathSync(cwd);
    if(cursor!==cwd)throw Error('skill_cwd_changed');
    const parts=relative(cwd,dirname(target)).split('/');
    for(const part of parts){cursor=join(cursor,part);if(!existsSync(cursor)){if(!create)continue;mkdirSync(cursor,{mode:0o700});}const stat=existsSync(cursor)?lstatSync(cursor):null;if(stat&&(!stat.isDirectory()||stat.isSymbolicLink()))throw Error('skill_path_unowned');}
    // lstat also detects dangling symlinks (existsSync follows them).
    try {const stat=lstatSync(target);if(!stat.isFile()||stat.isSymbolicLink())throw Error('skill_file_unowned');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    return target;
  }
  integrity(row:SkillInstallation|null):'intact'|'modified'|'absent'{
    if(!row)return 'absent';
    try {for(const [path,digest]of Object.entries(row.files)){const file=this.safe(row.packageCwd||row.cwd,row.packageId,path);if(!existsSync(file)||hash(readFileSync(file))!==digest)return 'modified';}return Object.keys(row.files).length?'intact':'absent';}catch{return 'modified';}
  }
  install(target:SkillTarget & {inheritedFrom?:string},id:string,revision?:number,bundle:SkillPackage=skillPackage(id)){
    const old=this.read(target.cwd,id);if(old&&old.revision!==revision)throw Error('skill_revision_conflict');
    // Preflight all files. Never claim an existing unowned file, even if identical.
    for(const path of Object.keys(bundle.files)){const file=this.safe(target.cwd,id,path);if(existsSync(file)&&(!old?.files[path]||hash(readFileSync(file))!==old.files[path]))throw Error('skill_user_file_conflict: '+path);}
    const row:SkillInstallation={...old,...target,packageId:id,version:bundle.version,enabled:false,installedAt:Date.now(),revision:(old?.revision||0)+1,files:{...old?.files}};
    // Revoke first; a partial update can never remain authorized. Journal file ownership before writing.
    this.save(row);
    const retained:string[]=[];
    for(const [path,digest]of Object.entries(row.files)){
      if(Object.hasOwn(bundle.files,path))continue;
      try{
        const file=this.safe(target.cwd,id,path);
        if(existsSync(file)){
          if(hash(readFileSync(file))!==digest){retained.push(path);delete row.files[path];continue;}
          unlinkSync(file);
        }
        delete row.files[path];
      }catch{retained.push(path);}
      this.save(row);
    }
    for(const [path,bytes]of Object.entries(bundle.files)){
      const file=this.safe(target.cwd,id,path,true),temp=file+'.'+randomUUID();
      row.files[path]=hash(bytes);this.save(row);
      writeFileSync(temp,bytes,{mode:0o600,flag:'wx'});renameSync(temp,file);
    }
    row.enabled=true;row.retained=retained;this.save(row);return row;
  }
  configure(cwd:string,id:string,revision:number|undefined,configuration:SkillConfiguration){const row=this.require(cwd,id,revision);row.configuration=configuration;row.revision++;this.save(row);return row;}
  require(cwd:string,id:string,revision?:number){const row=this.read(cwd,id);if(!row)throw Error('skill_not_installed');if(revision!==undefined&&row.revision!==revision)throw Error('skill_revision_conflict');return row;}
  disable(cwd:string,id:string,revision?:number){
    const row=this.require(cwd,id,revision);row.enabled=false;row.revision++;this.save(row);const retained:string[]=[];
    const paths=Object.keys(row.files);
    for(const [path,digest]of Object.entries(row.files)){
      try{const file=this.safe(cwd,id,path);if(!existsSync(file)){delete row.files[path];continue;}if(hash(readFileSync(file))!==digest){retained.push(path);continue;}unlinkSync(file);delete row.files[path];}
      catch{retained.push(path);}
    }
    row.retained=retained;this.save(row);this.pruneEmptyDirectories(cwd,id,paths);return row;
  }
  /** Only empty ancestors of journaled files; never recurse into user content. */
  private pruneEmptyDirectories(cwd:string,id:string,paths:string[]){
    const directories=new Set<string>();
    for(const path of paths){try{let directory=dirname(this.safe(cwd,id,path));while(within(join(cwd,'.agents'),directory)){directories.add(directory);directory=dirname(directory);}}catch{}}
    for(const directory of [...directories].sort((a,b)=>b.length-a.length)){
      try{const stat=lstatSync(directory);if(stat.isDirectory()&&!stat.isSymbolicLink())rmdirSync(directory);}catch{/* Non-empty, missing or user-owned paths stay in place. */}
    }
  }
  inherited(projectConfig:string,id:string){
    return this.records(id).filter(row=>row.inheritedFrom===projectConfig);
  }
  records(id:string){
    if(!existsSync(this.root))return [];
    const rows:SkillInstallation[]=[];
    for(const file of readdirSync(this.root).filter(file=>/^[a-f0-9]{64}\.json$/.test(file))){
      try{
      const path=join(this.root,file);if(!lstatSync(path).isFile()||lstatSync(path).isSymbolicLink())continue;
      const row=JSON.parse(readFileSync(path,'utf8')) as SkillInstallation;
      if(row.packageId===id&&typeof row.cwd==='string'&&row.files&&file===this.key(row.cwd,id)+'.json')rows.push(row);
      }catch{/* Unreadable or corrupt journals are never cleanup authority. */}
    }
    return rows;
  }
  remove(cwd:string,id:string,revision?:number){const row=this.disable(cwd,id,revision);if(row.retained?.length)return row;unlinkSync(this.path(cwd,id));return null;}
}
