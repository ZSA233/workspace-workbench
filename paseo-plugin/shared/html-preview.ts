/** Runtime-neutral HTML snapshot contract. Never passed to the previewed document. */
export const HTML_PREVIEW_PROTOCOL = 1;
export const HTML_SOURCE_BYTES = 32 * 1024 * 1024;
// The native source tab renders one Text node. Keep it separate from the chunked page preview.
export const HTML_INLINE_TEXT_BYTES = 2 * 1024 * 1024;
export const HTML_RESOURCE_BYTES = 4 * 1024 * 1024;
export const HTML_SNAPSHOT_BYTES = 32 * 1024 * 1024;
export const HTML_CACHE_BYTES = 64 * 1024 * 1024;
export const HTML_CHUNK_BYTES = 256 * 1024;
export const HTML_MAX_RESOURCES = 128;
export const HTML_MAX_DEPTH = 8;
export const isHtmlPath = (path: string) => /\.html?$/i.test(path);
export type HtmlOperation =
  | { action: 'create'; requestId: string; version?: string }
  | { action: 'read'; snapshotId: string; offset: number }
  | { action: 'validate' | 'release'; snapshotId: string }
  | { action: 'cancel'; requestId: string };
export type HtmlSource =
  | { kind: 'workbench'; projectConfig: string; workspaceId: string; instance: string; path: string }
  | { kind: 'native'; workspaceId: string; path: string };
export type HtmlSnapshot = { protocol: 1; snapshotId: string; size: number; sha256: string; version: string; warnings: string[] };
export type HtmlChunk = { snapshotId: string; size: number; offset: number; data: string; sha256: string };

const sizeLabels = {
  html: ['HTML file', 'HTML 主文件'],
  resource: ['Linked resource', '单个关联资源'],
  input: ['HTML and linked resources', 'HTML 与关联资源合计'],
  snapshot: ['Expanded HTML preview', '展开后的 HTML 预览'],
  css: ['Expanded stylesheet', '展开后的样式表'],
  text: ['Source text', '源码直接显示'],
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
