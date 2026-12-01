export type DocumentMedia = { kind: 'image' | 'video'; mime: string };
export const DOCUMENT_MEDIA_CHUNK_BYTES = 256 * 1024;
export const DOCUMENT_IMAGE_BYTES = 32 * 1024 * 1024;
export const DOCUMENT_VIDEO_BYTES = 128 * 1024 * 1024;
export const DOCUMENT_MEDIA_CACHE_BYTES = 192 * 1024 * 1024;

/** Inspect content, not just a suffix. SVG is rendered only as an image source. */
export function documentMedia(prefix: Uint8Array, path: string): DocumentMedia | undefined {
  const p = prefix, ascii = (start:number,end:number) => String.fromCharCode(...p.subarray(start,end)), extension = path.split('.').at(-1)?.toLowerCase();
  const image = (mime:string):DocumentMedia => ({kind:'image',mime}), video = (mime:string):DocumentMedia => ({kind:'video',mime});
  if (p.length>=8 && [137,80,78,71,13,10,26,10].every((n,i)=>p[i]===n)) return image('image/png');
  if (p[0]===255 && p[1]===216 && p[2]===255) return image('image/jpeg');
  if (/^GIF8[79]a$/.test(ascii(0,6))) return image('image/gif');
  if (ascii(0,4)==='RIFF' && ascii(8,12)==='WEBP') return image('image/webp');
  if (p.length>=26 && p[0]===66 && p[1]===77 && p.subarray(6,10).every(n=>n===0)) return image('image/bmp');
  if (p.length>=6 && p[0]===0 && p[1]===0 && p[2]===1 && p[3]===0) return image('image/vnd.microsoft.icon');
  if (extension==='svg' && /<svg(?:\s|>)/i.test(new TextDecoder().decode(p))) return image('image/svg+xml');
  const boxSize=p.length>=4?p[0]*16777216+p[1]*65536+p[2]*256+p[3]:0;
  if (ascii(4,8)==='ftyp' && boxSize>=16 && boxSize<=p.length) {
    const brands=ascii(8,Math.min(64,p.length));
    if (/avif|avis/.test(brands)) return image('image/avif');
    if (/heic|heix|hevc|hevx|mif1|msf1/.test(brands) && ['heic','heif','hif'].includes(extension||'')) return image('image/heic');
    if (extension==='m4a') return;
    return video(brands.startsWith('qt  ')?'video/quicktime':'video/mp4');
  }
  if (p[0]===0x1a && p[1]===0x45 && p[2]===0xdf && p[3]===0xa3) return video(extension==='mkv'?'video/x-matroska':'video/webm');
  if (ascii(0,4)==='OggS' && (extension==='ogv'||ascii(0,Math.min(256,p.length)).includes('theora'))) return video('video/ogg');
  if (ascii(0,4)==='RIFF' && ascii(8,12)==='AVI ') return video('video/x-msvideo');
  return;
}
