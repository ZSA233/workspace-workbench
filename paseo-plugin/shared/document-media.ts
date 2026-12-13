import {previewBytes,imageTypes,videoTypes} from './preview-registry.ts';
export type DocumentMedia = { kind: 'image' | 'video' | 'pdf'; mime: string };
export const DOCUMENT_MEDIA_CHUNK_BYTES = previewBytes.chunk;
export const DOCUMENT_IMAGE_BYTES = previewBytes.image;
export const DOCUMENT_VIDEO_BYTES = previewBytes.video;
export const DOCUMENT_MEDIA_CACHE_BYTES = previewBytes.mediaCache;

/** Inspect content, not just a suffix. SVG is rendered only as an image source. */
export function documentMedia(prefix: Uint8Array, path: string): DocumentMedia | undefined {
  const p = prefix, ascii = (start:number,end:number) => String.fromCharCode(...p.subarray(start,end)), extension = path.split('.').at(-1)?.toLowerCase();
  const image = (mime:string):DocumentMedia => ({kind:'image',mime}), video = (mime:string):DocumentMedia => ({kind:'video',mime});
  if (/^%PDF-\d\.\d/.test(ascii(0,8))) return {kind:'pdf',mime:'application/pdf'};
  if (p.length>=8 && [137,80,78,71,13,10,26,10].every((n,i)=>p[i]===n)) return image(imageTypes.png);
  if (p[0]===255 && p[1]===216 && p[2]===255) return image(imageTypes.jpeg);
  if (/^GIF8[79]a$/.test(ascii(0,6))) return image(imageTypes.gif);
  if (ascii(0,4)==='RIFF' && ascii(8,12)==='WEBP') return image(imageTypes.webp);
  if (p.length>=26 && p[0]===66 && p[1]===77 && p.subarray(6,10).every(n=>n===0)) return image(imageTypes.bmp);
  if (p.length>=6 && p[0]===0 && p[1]===0 && p[2]===1 && p[3]===0) return image(imageTypes.ico);
  if (['II\x2a\0','MM\0\x2a'].includes(ascii(0,4))) return image(imageTypes.tiff);
  if (p[0]===255 && p[1]===10 || ascii(0,12)==='\0\0\0\x0cJXL \r\n\x87\n') return image(imageTypes.jxl);
  if (extension==='svg' && /<svg(?:\s|>)/i.test(new TextDecoder().decode(p))) return image(imageTypes.svg);
  const boxSize=p.length>=4?p[0]*16777216+p[1]*65536+p[2]*256+p[3]:0;
  if (ascii(4,8)==='ftyp' && boxSize>=16 && boxSize<=p.length) {
    const brands=ascii(8,boxSize);
    if (/avif|avis/.test(brands)) return image(imageTypes.avif);
    if (/heic|heix|hevc|hevx|mif1|msf1/.test(brands) && ['heic','heif','hif'].includes(extension||'')) return image(extension==='heif'?imageTypes.heif:imageTypes.heic);
    if (extension==='m4a') return;
    return video(brands.startsWith('qt  ')?videoTypes.mov:videoTypes.mp4);
  }
  if (p[0]===0x1a && p[1]===0x45 && p[2]===0xdf && p[3]===0xa3) return video(extension==='mkv'?videoTypes.mkv:videoTypes.webm);
  if (ascii(0,4)==='OggS' && (extension==='ogv'||ascii(0,Math.min(256,p.length)).includes('theora'))) return video(videoTypes.ogv);
  if (ascii(0,4)==='RIFF' && ascii(8,12)==='AVI ') return video(videoTypes.avi);
  return;
}
