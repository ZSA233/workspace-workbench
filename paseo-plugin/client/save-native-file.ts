import { CHAT_MEDIA_CHUNK_BYTES, type ChatMediaChunk } from '../shared/chat-media-limits.ts';
import type { NativeFileDownload, NativeFileRequest } from '../shared/native-file.ts';
import type { NativeFileTarget } from './native-file-state.ts';
import { canSave, checksum, decode, delegateDownload, pickSaveDestination, type SaveDestination, type SaveWriter } from './files-platform.ts';
import { checkSaveSize } from './desktop-file-save.ts';

export async function saveNativeFile(target: NativeFileTarget, call: (input: NativeFileRequest) => Promise<unknown>, progress: (offset: number, size: number) => void) {
  const name = target.path.replace(/\\/g, '/').split('/').at(-1)!;
  let destination: SaveDestination | undefined, writer: SaveWriter | undefined;
  try {
    if (canSave()) destination = await pickSaveDestination(name);
    const scope = { workspaceId: target.workspaceId, path: target.path };
    const selected = await call({ ...scope, action: 'download', offset: 0 }) as NativeFileDownload;
    if (selected.serverId !== target.serverId || selected.name !== name || !Number.isSafeInteger(selected.size) || selected.size < 0 || !/^[a-f0-9]{64}$/.test(selected.revision)) throw Error('文件下载信息不匹配，请重新打开文件');
    checkSaveSize(destination, selected.size);
    if (!destination) { await delegateDownload(selected.url, selected.serverId, selected.name); return 'delegated' as const; }
    writer = await destination.open();
    for (let offset = 0; offset < selected.size; offset += CHAT_MEDIA_CHUNK_BYTES) {
      const chunk = await call({ ...scope, action: 'chunk', offset, revision: selected.revision }) as ChatMediaChunk;
      const bytes = decode(chunk.base64);
      if (chunk.offset !== offset || chunk.size !== selected.size || chunk.revision !== selected.revision || bytes.length !== Math.min(CHAT_MEDIA_CHUNK_BYTES, selected.size - offset) || checksum(bytes) !== chunk.sha256) throw Error('文件已改变或校验失败，请重新下载');
      await writer.write(bytes); progress(offset + bytes.length, selected.size);
    }
    const completion = destination.completion || 'complete';
    await writer.close(); writer = undefined; destination = undefined;
    return completion;
  } catch (error) {
    await writer?.abort().catch(() => {}); await destination?.discard().catch(() => {});
    if ((error as Error).name !== 'AbortError') throw error;
    return 'cancelled' as const;
  }
}
