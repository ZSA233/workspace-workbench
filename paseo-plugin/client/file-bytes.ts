// Encoding and disposable IDs must also work before any crypto or browser service initializes.
const web=globalThis as any;
export function encode(data: Uint8Array): string {
  let binary = ''; for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i, i + 8192));
  return web.btoa(binary);
}
export function decode(value: string): Uint8Array { const s = web.atob(value); return Uint8Array.from(s, (c: string) => c.charCodeAt(0)); }
export const newFileId = () => web.crypto?.randomUUID?.() || `f_${Date.now()}_${Math.random().toString(36).slice(2)}`;
