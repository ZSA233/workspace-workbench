import type {NativeFileRequest,NativeFileStat} from '../shared/native-file.ts';
import {outboundFileName,type NativeOutboundEntry} from '../shared/outbound.ts';
import type {FileEntry} from '../shared/files.ts';
import type {NativeFileTarget} from './native-file-state.ts';

// Export is a read. Read-only/protected flags govern mutations, not explicit sharing.
export function canSendFiles(entries:readonly FileEntry[]):boolean {
  return entries.length>0&&entries.length<=20&&entries.every(e=>e.kind==='file'&&e.size>0&&e.size<=20*1024*1024);
}

/** Runs once on click, never while the tree or native selection is rendering. */
export async function prepareNativeOutboundEntry(target:NativeFileTarget,call:(input:NativeFileRequest)=>Promise<unknown>):Promise<NativeOutboundEntry> {
  const stat=await call({action:'stat',workspaceId:target.workspaceId,serverId:target.serverId,path:target.path,offset:0}) as NativeFileStat;
  if(stat.serverId!==target.serverId||stat.name!==outboundFileName(target.path)||!Number.isSafeInteger(stat.size)||stat.size<0||!/^[a-f0-9]{64}$/.test(stat.revision))throw Error('文件信息不匹配，请重新打开文件');
  if(stat.size<=0||stat.size>20*1024*1024)throw Error('每个文件需为 1 字节至 20 MiB');
  return {source:'native',serverId:target.serverId,workspaceId:target.workspaceId,path:target.path,version:stat.revision};
}
