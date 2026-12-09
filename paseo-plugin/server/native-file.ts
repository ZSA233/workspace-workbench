import { createHash } from 'node:crypto';
import { constants } from './io/fs.ts';
import { lstat, open, realpath } from './io/fs-promises.ts';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import type { HostConnection } from './host-connection.ts';
import type { NativeFileRequest } from '../shared/native-file.ts';
import { CHAT_MEDIA_CHUNK_BYTES } from '../shared/chat-media-limits.ts';
import type { NativeOutboundEntry } from '../shared/outbound.ts';

const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const inside = (root: string, path: string) => { const value = relative(root, path); return value !== '..' && !value.startsWith('..' + sep) && !isAbsolute(value); };

/** Resolve through the selected native workspace; clients never supply an export root. */
export async function handleNativeFile(host: HostConnection, input: NativeFileRequest) {
  return host.run(async (api, client) => {
    const serverId = client.getLastServerInfoMessage?.()?.serverId;
    if (input.serverId && input.serverId !== serverId) throw Error('文件宿主不匹配，请重新打开文件');
    const workspace = await api.workspaces.ref(input.workspaceId).refresh();
    if (!workspace?.workspaceDirectory) throw Error('会话工作区不可用，请重新打开文件');
    if (input.path.includes('\0') || /^[a-z][a-z\d+.-]*:\/\//i.test(input.path)) throw Error('文件路径无效');
    const directory = workspace.workspaceDirectory, requested = resolve(directory, input.path);
    if (!inside(resolve(directory), requested)) throw Error('文件不在当前会话工作区内');
    const [root, path] = await Promise.all([realpath(directory), realpath(requested)]);
    if (!inside(root, path)) throw Error('文件不在当前会话工作区内');
    const approved = await lstat(path);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat();
      if (!stat.isFile()) throw Error('请选择一个文件');
      if (stat.dev !== approved.dev || stat.ino !== approved.ino || await realpath(path) !== path) throw Error('文件已改变，请重新下载');
      const revision = digest(JSON.stringify([workspace.id, root, path, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]));
      if (input.action === 'stat') {
        if (!serverId) throw Error('文件宿主不可用，请重试');
        return {serverId, name:basename(requested), size:stat.size, revision};
      }
      if (input.action === 'chunk') {
        if (!input.revision || input.revision !== revision) throw Error('文件已改变，请重新下载');
        if (input.offset > stat.size || input.offset % CHAT_MEDIA_CHUNK_BYTES) throw Error('文件读取位置无效');
        const bytes = Buffer.alloc(Math.min(CHAT_MEDIA_CHUNK_BYTES, stat.size - input.offset));
        const { bytesRead } = await file.read(bytes, 0, bytes.length, input.offset);
        const after = await file.stat();
        if (bytesRead !== bytes.length || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) throw Error('文件已改变，请重新下载');
        return { offset: input.offset, size: stat.size, revision, base64: bytes.toString('base64'), sha256: digest(bytes) };
      }
      if (!client.requestDownloadToken || !client.getLastServerInfoMessage) throw Error('宿主暂不支持文件下载');
      const token = await client.requestDownloadToken(directory, relative(directory, requested));
      if (!token.token || token.error || !serverId) throw Error(token.error || '下载连接不可用，请重试');
      const after = await file.stat();
      if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) throw Error('文件已改变，请重新下载');
      return { url: '/api/files/download?token=' + encodeURIComponent(token.token), serverId, name: basename(requested), size: stat.size, revision };
    } finally { await file.close(); }
  }, true);
}

/** Same native root/revision checks as download; bytes stay server to server. */
export async function readNativeOutboundFile(host:HostConnection,entry:NativeOutboundEntry,offset:number) {
  const chunk=await handleNativeFile(host,{action:'chunk',workspaceId:entry.workspaceId,serverId:entry.serverId,path:entry.path,revision:entry.version,offset});
  if(typeof chunk.base64!=='string'||typeof chunk.sha256!=='string'||typeof chunk.offset!=='number'||chunk.size<=0||chunk.size>20*1024*1024)throw Error('outbound_file_limit');
  return {data:chunk.base64,sha256:chunk.sha256,size:chunk.size,offset:chunk.offset};
}
