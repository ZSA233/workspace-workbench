import {previewKind,previewBytes} from './preview-registry.ts';
/** Runtime-neutral HTML snapshot contract. Never passed to the previewed document. */
export const HTML_PREVIEW_PROTOCOL = 1;
export const HTML_SOURCE_BYTES = previewBytes.html;
export const HTML_RESOURCE_BYTES = previewBytes.resource;
export const HTML_SNAPSHOT_BYTES = previewBytes.snapshot;
export const HTML_CACHE_BYTES = previewBytes.htmlCache;
export const HTML_CHUNK_BYTES = previewBytes.chunk;
export const HTML_MAX_RESOURCES = 128;
export const HTML_MAX_DEPTH = 8;
export const HTML_IMAGE_BYTES = previewBytes.inlineImage;
export const isHtmlPath = (path:string) => previewKind(path)==='html';
export const HTML_MAX_LINKS = 12;
/** Displayed by the host as a filename, never as a URL or a path from the frame. */
export function isHtmlSibling(name:unknown):name is string {
  return typeof name==='string' && name.length<=255 && !name.startsWith('.') &&
    !/[\x00-\x1f\x7f/\\:?#%\u202a-\u202e\u2066-\u2069]/.test(name) && isHtmlPath(name);
}
export type HtmlOperation =
  | { action: 'create'; requestId: string; version?: string; images?:boolean }
  | { action: 'image'; snapshotId:string; url:string; offset:number; version?:string }
  | { action: 'read'; snapshotId: string; offset: number }
  | { action: 'validate' | 'release'; snapshotId: string }
  | { action: 'cancel'; requestId: string };
export type HtmlSource =
  | { kind: 'workbench'; projectConfig: string; workspaceId: string; instance: string; path: string }
  | { kind: 'native'; workspaceId: string; path: string };
export type HtmlSnapshot = { protocol: 1; snapshotId: string; size: number; sha256: string; version: string; warnings: string[]; links?:string[]; imageChannel?:string };
export type HtmlChunk = { snapshotId: string; size: number; offset: number; data: string; sha256: string };

const sizeLabels = {
  html: ['HTML file', 'HTML 主文件'],
  resource: ['Linked resource', '单个关联资源'],
  input: ['HTML and linked resources', 'HTML 与关联资源合计'],
  snapshot: ['Expanded HTML preview', '展开后的 HTML 预览'],
  css: ['Expanded stylesheet', '展开后的样式表'],
} as const;

export type HtmlSizeKind = keyof typeof sizeLabels;

export function htmlSizeMessage(kind:HtmlSizeKind, bytes:number, limit:number, zh:boolean):string {
  const mib = 1024 * 1024;
  const actual = Number((bytes / mib).toFixed(2));
  // Avoid saying "32 MiB exceeds 32 MiB" at the exact boundary.
  const size = actual > limit / mib ? `${actual} MiB` : `${bytes} B`;
  const [english, chinese] = sizeLabels[kind];
  return zh
    ? `${chinese}为 ${size}，超过 ${limit / mib} MiB 上限。可下载原文件查看。`
    : `${english} (${size}) exceeds the ${limit / mib} MiB limit. Download the original file to view it.`;
}

export function htmlSourceText(bytes:Uint8Array):string {
  const encoding=bytes[0]===255&&bytes[1]===254?'utf-16le':bytes[0]===254&&bytes[1]===255?'utf-16be':'utf-8';
  return new TextDecoder(encoding).decode(bytes);
}
