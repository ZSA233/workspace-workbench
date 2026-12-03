/** Runtime-neutral HTML snapshot contract. Never passed to the previewed document. */
export const HTML_PREVIEW_PROTOCOL = 1;
export const HTML_SOURCE_BYTES = 2 * 1024 * 1024;
export const HTML_RESOURCE_BYTES = 4 * 1024 * 1024;
export const HTML_SNAPSHOT_BYTES = 16 * 1024 * 1024;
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

export function htmlSourceText(bytes:Uint8Array):string {
  const encoding=bytes[0]===255&&bytes[1]===254?'utf-16le':bytes[0]===254&&bytes[1]===255?'utf-16be':'utf-8';
  return new TextDecoder(encoding).decode(bytes);
}
