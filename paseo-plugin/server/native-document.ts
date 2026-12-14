import {join} from 'node:path';
import type {FileHandle} from './io/fs-promises.ts';
import type {z} from 'zod';
import type {nativeDocumentInput} from '../shared/native-document.ts';
import type {HostConnection} from './host-connection.ts';
import {DocumentReads} from './backend/documents.ts';
import {hash,WorkbenchError} from './backend/storage.ts';
import {SyntaxService} from './backend/syntax-service.ts';
import {nativeHtmlFiles} from './html-preview.ts';

type Context=Awaited<ReturnType<typeof nativeHtmlFiles>>&{workspace:{id:string};instance:string};
class NativeReads extends DocumentReads<Context>{
  protected metadata(){return false;}
  protected opened<T>(context:Context,path:string,version:string|undefined,read:(handle:FileHandle,size:number,version:string)=>Promise<T>){
    return context.opened(path,(handle,size,identity)=>{
      if(version&&version!==identity)throw new WorkbenchError('file_source_changed','File changed. Refresh to read the new version.');
      return read(handle,size,identity);
    });
  }
}

/** Resolve the host root afresh on each request. Client paths never supply a root. */
export function nativeDocuments(host:HostConnection,root:string|null){
  const reads=new NativeReads(new SyntaxService(root?join(root,'server/backend/syntax-worker.ts'):undefined));
  return {close:()=>reads.syntax.close(),async handle({workspaceId,path,request}:z.infer<typeof nativeDocumentInput>){
    const resolve=()=>nativeHtmlFiles(host,workspaceId,path);
    const selection=await resolve(),instance=hash(selection.files.key);
    if(!request)return {path:selection.path,instance,prefix:selection.prefix,...(selection.external?{external:true}:{})};
    const changed=()=>new WorkbenchError('workspace_instance_changed','Session Workspace changed. Reopen the file.');
    if(request.workspaceId!==workspaceId||request.instance!==instance)throw changed();
    if(request.action!=='document-cancel'&&request.action!=='document-asset'&&request.path!==selection.path)throw changed();
    const result=await reads.request({...selection,instance,workspace:{id:workspaceId}},request);
    if((await resolve()).files.key!==selection.files.key)throw changed();
    return result;
  }};
}
