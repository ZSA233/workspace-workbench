import {basename,isAbsolute,relative,resolve,sep} from 'node:path';
import {lstat,realpath} from '../io/fs-promises.ts';
import {isHtmlPath} from '../../shared/html-preview.ts';
import {htmlPreviewPathProtected} from './html-preview-paths.ts';
import type {FileRoots} from './file-roots.ts';
import {WorkbenchError} from './storage.ts';
const within=(root:string,path:string)=>{const value=relative(root,path);return !isAbsolute(value)&&value!=='..'&&!value.startsWith('..'+sep);};
export type HtmlLocation={root?:string;instance?:string;protectedPaths:string[]};
async function managedContext(roots:FileRoots,full:string){
  if(!within(roots.workspaces.config.treesRoot,full))return;
  const identified=await roots.workspaces.observationRecords.request('identify',{directory:full});
  if(!identified.matched||identified.workspaceId==='main')return;
  const context=await roots.context(identified.workspaceId);
  if(context.workspace.managed===true&&within(context.root,full))return context;
}

/** A hint for the host's explicit switch to the registered owner. This does
 * not authorize a native read or change the calling session's file root. */
export async function managedHtmlOwner(roots:FileRoots,path:string){
  const config=roots.workspaces.config;
  if(!isAbsolute(path)||resolve(path)!==path||!isHtmlPath(path)||!within(config.treesRoot,path)||
    htmlPreviewPathProtected(relative(config.treesRoot,path).split(sep)))return null;
  const context=await managedContext(roots,path);
  if(!context)return null;
  const name=relative(context.root,path).split(sep).join('/');
  if(roots.previewMetadata(context,name)||await realpath(path)!==path)return null;
  const stat=await lstat(path);
  if(!stat.isFile()||stat.nlink!==1)return null;
  return {workspaceId:context.workspace.id,instance:context.instance,path:name,label:basename(context.root)};
}
/** Private server bridge: directory comes from Paseo, never from a file panel. */
export async function locateHtmlWorkspace(roots:FileRoots,directory:string,path:string):Promise<HtmlLocation>{
  const config=roots.workspaces.config,full=resolve(path),hostRoot=resolve(directory);
  if(!within(hostRoot,full))throw new WorkbenchError('path_outside_root','File is outside the session Workspace');
  const protectedPaths=[config.configPath,config.socketPath,config.socketPath+'.owner.json',config.stateRoot,config.recordsRoot,config.workspaceRoot,config.treesRoot];
  const context=await managedContext(roots,full);
  if(!context)return {protectedPaths};
  return {root:context.root,instance:context.instance,protectedPaths};
}
