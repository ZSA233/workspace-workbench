import {isAbsolute,relative,resolve,sep} from 'node:path';
import type {FileRoots} from './file-roots.ts';
import {WorkbenchError} from './storage.ts';
const within=(root:string,path:string)=>{const value=relative(root,path);return !isAbsolute(value)&&value!=='..'&&!value.startsWith('..'+sep);};
export type HtmlLocation={root?:string;instance?:string;protectedPaths:string[]};
/** Private server bridge: directory comes from Paseo, never from a file panel. */
export async function locateHtmlWorkspace(roots:FileRoots,directory:string,path:string):Promise<HtmlLocation>{
  const config=roots.workspaces.config,full=resolve(path),hostRoot=resolve(directory);
  if(!within(hostRoot,full))throw new WorkbenchError('path_outside_root','File is outside the session Workspace');
  const protectedPaths=[config.configPath,config.socketPath,config.socketPath+'.owner.json',config.stateRoot,config.recordsRoot,config.workspaceRoot,config.treesRoot];
  if(!within(config.treesRoot,full))return {protectedPaths};
  const identified=await roots.workspaces.observationRecords.request('identify',{directory:full});
  if(!identified.matched||identified.workspaceId==='main')return {protectedPaths};
  const context=await roots.context(identified.workspaceId);
  if(context.workspace.managed!==true||!within(context.root,full))return {protectedPaths};
  return {root:context.root,instance:context.instance,protectedPaths};
}
