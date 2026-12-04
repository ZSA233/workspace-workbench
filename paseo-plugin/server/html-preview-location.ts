import {isAbsolute,relative,sep} from 'node:path';
import {registeredProjects,withProject} from './projects.ts';
import {queryObserver} from './observer.ts';
import {WorkbenchError} from './backend/storage.ts';
import type {HtmlLocation} from './backend/html-preview-location.ts';
const within=(root:string,path:string)=>{const value=relative(root,path);return !isAbsolute(value)&&value!=='..'&&!value.startsWith('..'+sep);};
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
