import {isAbsolute,relative,resolve,sep} from 'node:path';
import {isHtmlPath} from '../shared/html-preview.ts';
import {registeredProjects,withProject} from './projects.ts';
import {queryObserver} from './observer.ts';
import {WorkbenchError} from './backend/storage.ts';
import type {HtmlLocation} from './backend/html-preview-location.ts';
const within=(root:string,path:string)=>{const value=relative(root,path);return !isAbsolute(value)&&value!=='..'&&!value.startsWith('..'+sep);};
export async function htmlPreviewOwner(path:string){
  if(!isAbsolute(path)||resolve(path)!==path||!isHtmlPath(path)||/[\x00-\x1f\\]/.test(path))return;
  // Never discover a new project from a path received from the client.
  const owners=registeredProjects().filter(p=>within(p.treesRoot,path));
  if(owners.length!==1)return;
  const project=owners[0];
  const response=await withProject({projectConfig:project.configPath},()=>queryObserver({method:'html.locate',params:{path,owner:true}}));
  if(!response.ok)return;
  const owner=(response.result as {owner?:{workspaceId:string;instance:string;path:string;label:string}})?.owner;
  if(!owner?.workspaceId||!owner.instance||!owner.path||!owner.label)return;
  return {projectConfig:project.configPath,workspaceId:owner.workspaceId,instance:owner.instance,path:owner.path,label:project.displayName+' / '+owner.label};
}
/** Only a registered, active Workspace may authorize a worktree underneath an
 * internal container. Naming a directory "worktrees" is not sufficient. */
export async function nativeHtmlLocation(directory:string,path:string):Promise<HtmlLocation|undefined>{
  const projects=registeredProjects({directory}).filter(project=>within(project.sourceRoot,path)||within(project.treesRoot,path))
    .sort((left,right)=>Number(within(right.treesRoot,path))-Number(within(left.treesRoot,path))||right.sourceRoot.length-left.sourceRoot.length||right.treesRoot.length-left.treesRoot.length);
  const project=projects[0];if(!project)return;
  const protectedPaths=[project.configPath,project.socketPath,project.socketPath+'.owner.json',project.stateRoot,project.recordsRoot,project.workspaceRoot,project.treesRoot];
  if(!within(project.treesRoot,path))return {protectedPaths};
  const response=await withProject({projectConfig:project.configPath},()=>queryObserver({method:'html.locate',params:{directory,path}}));
  if(!response.ok)throw new WorkbenchError(response.error?.code||'html_location_unavailable',response.error?.message||'Workspace file location is unavailable');
  return response.result as HtmlLocation;
}
