import {
  requirementAssetSelectable,
  type RequirementAsset,
} from '../shared/extensions/project-communications/requirements.ts';
import type { requirementContexts } from './requirement-contexts.ts';
import { canonicalArtifactMimeType } from '../shared/artifact-limits.ts';

export type RequirementContexts = Awaited<ReturnType<typeof requirementContexts>>;
type Labels = Pick<RequirementAsset, 'name' | 'mimeType'>;
type Hints = Partial<Labels> & { filename?: string; fileName?: string; type?: string; kind?: string };
const generic = /^(?:附件|文件|图片|视频|attachment|file|image|video)$/i;
const types = new Map(
  Object.entries({
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    pdf: 'application/pdf',
    txt: 'text/plain',
    md: 'text/markdown',
    csv: 'text/csv',
    json: 'application/json',
  }),
);

// Descriptive fields are hints only. Never copy a service URL, download id
// or permission from the raw attachment projection into the selected file.
export function requirementLabels(hints: Hints): Labels {
  const names = [hints.name, hints.filename, hints.fileName]
    .filter((n): n is string => typeof n === 'string' && !!n.trim())
    .map((n) => n.trim());
  const name = names.find((n) => !generic.test(n)) || names[0] || '附件';
  const labels = [hints.mimeType, hints.type, hints.kind]
    .filter((t): t is string => typeof t === 'string')
    .map((t) => t.trim().toLowerCase());
  const mimeType =
    labels.map(canonicalArtifactMimeType).find((t) => t !== 'application/octet-stream') ||
    types.get(/\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() || '') ||
    (labels.includes('image') ? 'image/*' : labels.includes('video') ? 'video/*' : 'application/octet-stream');
  return { name, mimeType };
}

export function enrichLabels<T extends Labels>(file: T, other: Labels): T {
  const name = generic.test(file.name) && !generic.test(other.name) ? other.name : file.name;
  const mime = file.mimeType;
  const upgrade =
    !mime ||
    mime === 'application/octet-stream' ||
    (mime.endsWith('/*') && other.mimeType?.startsWith(mime.slice(0, -1)));
  const mimeType = upgrade && other.mimeType ? other.mimeType : mime;
  return name === file.name && mimeType === mime ? file : { ...file, name, mimeType };
}

// One canonical selection per file, scoped to one record. Archive ids, file
// names and sizes alone never prove that a table attachment is the same file.
export function requirementAssets(table: RequirementAsset[], context?: RequirementContexts) {
  const entries = [
    ...table.map((asset) => ({ asset, resource: asset.resourceId })),
    ...(context?.assets || []).map(({ tableResourceId, ...asset }) => ({ asset, resource: tableResourceId })),
  ];
  // A table projection can be missing the digest even when the originating
  // message carries both ids. Never propagate conflicting digest claims.
  const hashes = new Map<string, string>();
  for (const { asset, resource } of entries) {
    if (!resource || !asset.sha256) continue;
    const known = hashes.get(resource);
    hashes.set(resource, known === undefined || known === asset.sha256 ? asset.sha256 : '');
  }
  const files = new Map<string, RequirementAsset>();
  const links = new Map<string, Set<string>>();
  for (const { asset, resource } of entries) {
    const sha = asset.sha256 || (resource && hashes.get(resource));
    const key = sha ? 'sha:' + sha : resource ? 'table:' + resource : 'archive:' + asset.id;
    const current = files.get(key);
    // Rich text can intentionally place an image at several text offsets.
    // Keep those positions independently selectable in the frozen document.
    if (current?.offset !== undefined && asset.offset !== undefined) {
      files.set('inline:' + asset.id, asset);
      continue;
    }
    // Prefer the inline/table copy for the gallery and default selection,
    // but keep a usable original if the table only has a placeholder.
    const candidate = sha && !asset.sha256 ? { ...asset, sha256: sha } : asset;
    if (!current) files.set(key, candidate);
    else if (!requirementAssetSelectable(current) && requirementAssetSelectable(candidate))
      files.set(key, enrichLabels(candidate, current));
    else files.set(key, enrichLabels(current, candidate));
    if (asset.messageKey) {
      const keys = links.get(asset.messageKey) || new Set<string>();
      keys.add(key);
      links.set(asset.messageKey, keys);
    }
  }
  const messages = context?.messages.map((message) => {
    const linkedAssetIds = Array.from(links.get(message.key) || [])
      .map((key) => files.get(key)!)
      .filter((asset) => asset.messageKey !== message.key)
      .map((asset) => asset.id);
    return linkedAssetIds.length ? { ...message, linkedAssetIds } : message;
  });
  return { assets: [...files.values()], messages, contextError: context?.contextError };
}
