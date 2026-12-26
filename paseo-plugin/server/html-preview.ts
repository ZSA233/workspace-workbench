import { externalPreviewParent } from './external-preview.ts';
import { constants } from './io/fs.ts';
import { lstat, open, realpath, type FileHandle } from './io/fs-promises.ts';
import { resolve, relative, isAbsolute, join, sep } from 'node:path';
import type { HostConnection } from './host-connection.ts';
import type { HtmlSource, HtmlOperation } from '../shared/html-preview.ts';
import type { HtmlFiles } from './backend/html-preview-builder.ts';
import { checkHtmlSize } from './backend/html-preview-limits.ts';
import { HtmlPreviews } from './backend/html-preview.ts';
import {readImageAsset} from './backend/documents.ts';
import { fileVersion } from './backend/file-roots.ts';
import { WorkbenchError } from './backend/storage.ts';
import {htmlPreviewPathProtected} from './backend/html-preview-paths.ts';
import {nativeHtmlLocation} from './html-preview-location.ts';
import type {HtmlLocation} from './backend/html-preview-location.ts';
const inside=(root:string,path:string)=>{const p=relative(root,path);return !isAbsolute(p)&&p!=='..'&&!p.startsWith('..'+sep);};
/** Native file selection is scoped by the host's current Workspace, never a client root. */
export async function nativeHtmlFiles(host:HostConnection,workspaceId:string,requested:string,locate:(directory:string,path:string)=>Promise<HtmlLocation|undefined>=nativeHtmlLocation){
  const directory=async()=>host.run(async api=>{const workspace=await api.workspaces.ref(workspaceId).refresh();if(!workspace?.workspaceDirectory)throw new WorkbenchError('workspace_not_found','Session Workspace is unavailable');return workspace.workspaceDirectory;},true);
  const original=await directory(),hostRoot=await realpath(original),lexical=resolve(original,requested);
  if(requested.includes('\0')||/^[a-z][a-z\d+.-]*:\/\//i.test(requested))throw new WorkbenchError('path_outside_root','File is outside the session Workspace');
  const external=!inside(resolve(original),lexical)&&!inside(hostRoot,lexical);
  const externalRoot=external?await externalPreviewParent(requested):undefined;
  const full=inside(resolve(original),lexical)?resolve(hostRoot,relative(resolve(original),lexical)):lexical,location=external?undefined:await locate(hostRoot,full);
  // A session may be rooted at the project while its file is in a registered
  // managed tree. Use that tree, never the surrounding state/other worktrees.
  // A session rooted more narrowly (e.g. one repository) keeps its narrow root.
  const selected=externalRoot??(location?.root&&inside(hostRoot,location.root)?location.root:hostRoot);
  if(location?.root&&!inside(location.root,selected))throw new WorkbenchError('path_outside_root','File is outside the session Workspace');
  const root=await realpath(selected);
  if(root!==selected||!inside(root,full))throw new WorkbenchError('workspace_instance_changed','Workspace file location changed; reopen the file');
  const path=relative(root,full).split(sep).join('/');
  const ancestors=root.split(sep),blockedRoot=location?.root
    ? htmlPreviewPathProtected(ancestors.filter(part=>part.toLowerCase()!=='.workspace-workbench'))||htmlPreviewPathProtected(relative(location.root,root).split(sep))
    : htmlPreviewPathProtected(ancestors);
  const protectedPaths=(location?.protectedPaths||[]).filter(value=>inside(root,value));
  const opened=async<T>(value:string,read:(handle:FileHandle,size:number,version:string)=>Promise<T>)=>{
    if(await realpath(original)!==hostRoot||await realpath(root)!==root)throw new WorkbenchError('workspace_instance_changed','Session Workspace changed; reopen the file');
    if(external&&value!==path)throw new WorkbenchError('path_protected','Only the selected external file can be read');
    const parts=value.split('/');
    if(!value||isAbsolute(value)||value.includes('\\')||parts.some(p=>!p||p==='.'||p==='..'||p.includes('\0'))||htmlPreviewPathProtected(parts)||blockedRoot||protectedPaths.some(internal=>inside(internal,join(root,...parts))))throw new WorkbenchError('path_protected','Internal files are unavailable in page previews');
    let selected=root;for(const part of parts){selected=join(selected,part);if((await lstat(selected)).isSymbolicLink())throw new WorkbenchError('path_symlink','Page previews cannot follow symbolic links');}
    const handle=await open(selected,constants.O_RDONLY|constants.O_NOFOLLOW|(external?constants.O_NONBLOCK:0));
    try{const before=await handle.stat();if(!before.isFile()||external&&(before.nlink!==1||await realpath(selected)!==selected||fileVersion(await lstat(selected))!==fileVersion(before)))throw new WorkbenchError('file_not_regular','Expected a regular file');const version=fileVersion(before);
      const result=await read(handle,before.size,version);
      if(fileVersion(await handle.stat())!==version||await realpath(selected)!==selected||fileVersion(await lstat(selected))!==version||await realpath(original)!==hostRoot)throw new WorkbenchError('file_source_changed','File changed while reading');
      return result;
    }finally{await handle.close();}
  };
  const access=(value:string,limit?:number)=>opened(value,async(handle,size,version)=>{
    if(limit!==undefined)checkHtmlSize(value===path?'html':'resource',size,limit);
      const bytes=Buffer.alloc(limit===undefined?0:size);let offset=0;while(offset<bytes.length){const part=await handle.read(bytes,offset,bytes.length-offset,offset);if(!part.bytesRead)throw new WorkbenchError('file_source_changed','File changed while reading');offset+=part.bytesRead;}
    return {bytes,version};
  });
  const files:HtmlFiles={key:JSON.stringify([workspaceId,hostRoot,root,location?.instance,protectedPaths,external?path:null]),read:(p,limit)=>access(p,limit),stat:async p=>(await access(p)).version,
    image:external?undefined:(p,offset,version)=>opened(p,(handle,size,identity)=>{
      if(version&&version!==identity)throw new WorkbenchError('file_source_changed','Image changed during preview');
      return readImageAsset(handle,size,identity,p,offset);
    })};
  return {path,files,opened,external,prefix:external?'':relative(hostRoot,root).split(sep).join('/')};
}
export function createHtmlPreviewHandler(host:HostConnection){
  const previews=new HtmlPreviews();
  return {close:()=>previews.close(),async native(source:Extract<HtmlSource,{kind:'native'}>,operation:HtmlOperation){const {files,path}=await nativeHtmlFiles(host,source.workspaceId,source.path);const result=await previews.request(files,path,operation);const current=await nativeHtmlFiles(host,source.workspaceId,source.path);if(current.files.key!==files.key){previews.retire(files.key);throw new WorkbenchError('workspace_instance_changed','Session Workspace changed; reopen the file');}return result;}};
}
