import type { FileRoots } from './file-roots.ts';
import { fileVersion } from './file-roots.ts';
import { FILE_CHUNK_BYTES } from '../../shared/files.ts';
import { hash, WorkbenchError } from './storage.ts';

/** Bounded server-to-server reads. These never enter the browser download queue. */
export async function readOutboundFile(roots:FileRoots,input:{workspaceId:string;instance:string;path:string;version:string;offset:number}) {
 const context=await roots.context(input.workspaceId,input.instance);
 if(roots.metadata(context,input.path))throw new WorkbenchError('path_protected','Select an ordinary file');
 const handle=await roots.read(context,input.path);
 try {
  const stat=await handle.stat();
  if(!stat.isFile()||stat.size<=0||stat.size>20*1024*1024)throw new WorkbenchError('outbound_file_limit','Files must be between 1 byte and 20 MiB');
  if(fileVersion(stat)!==input.version)throw new WorkbenchError('file_source_changed','The selected file changed; select its new version');
  if(input.offset>stat.size)throw new WorkbenchError('file_offset_conflict','Offset exceeds file size');
  const bytes=Buffer.alloc(Math.min(FILE_CHUNK_BYTES,stat.size-input.offset));
  let offset=0;
  while(offset<bytes.length){const next=await handle.read(bytes,offset,bytes.length-offset,input.offset+offset);if(!next.bytesRead)throw new WorkbenchError('file_source_changed','The source file ended early');offset+=next.bytesRead;}
  if(fileVersion(await handle.stat())!==input.version)throw new WorkbenchError('file_source_changed','The selected file changed while reading');
  return {data:bytes.toString('base64'),sha256:hash(bytes),size:stat.size,offset:input.offset};
 } finally {await handle.close();}
}
