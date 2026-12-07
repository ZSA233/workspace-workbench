import type { SaveDestination } from './files-platform.ts';

export const DESKTOP_SAVE_BYTES = 64 * 1024 * 1024;

/** Paseo's Electron session exposes the picker but denies fileSystem writes. */
export function desktopDownloadAvailable(web: any): boolean {
  const ua = web.navigator?.userAgent || '';
  return /\bPaseo\//i.test(ua) && /\bElectron\//.test(ua)
    && Boolean(web.document?.createElement && web.URL?.createObjectURL && web.Blob);
}

/** Hand verified bytes to the existing client download manager, without a new bridge. */
export function desktopDownloadDestination(name: string, web: any): SaveDestination {
  let state: 'new' | 'open' | 'closed' | 'aborted' = 'new', size = 0;
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const discard = async () => { parts.length = 0; if (state !== 'closed') state = 'aborted'; };
  return { completion: 'delegated', maxBytes: DESKTOP_SAVE_BYTES, discard,
    open: async () => {
      if (state !== 'new') throw Error('Download destination is no longer writable');
      state = 'open';
      return {
        write: async bytes => {
          if (state !== 'open') throw Error('Download destination is no longer writable');
          if (size + bytes.byteLength > DESKTOP_SAVE_BYTES) throw Error('当前客户端下载上限为 64 MiB，请在浏览器中保存此文件');
          parts.push(new Uint8Array(bytes)); size += bytes.byteLength;
        },
        close: async () => {
          if (state !== 'open') throw Error('Download destination is no longer writable');
          const blob = new web.Blob(parts, { type: 'application/octet-stream' }); parts.length = 0;
          const url = web.URL.createObjectURL(blob), link = web.document.createElement('a');
          state = 'closed';
          try {
            link.href = url; link.download = name; link.rel = 'noopener';
            web.document.body.appendChild(link); link.click();
          } catch (error) { web.URL.revokeObjectURL(url); throw error; }
          finally { link.remove(); }
          // The client may still be reading while its save dialog is open.
          web.setTimeout(() => web.URL.revokeObjectURL(url), 60_000);
        }, abort: discard,
      };
    },
  };
}

export function checkSaveSize(destination: SaveDestination | undefined, size: number): void {
  if (destination?.maxBytes !== undefined && size > destination.maxBytes)
    throw Error('当前客户端下载上限为 64 MiB，请在浏览器中保存此文件');
}
