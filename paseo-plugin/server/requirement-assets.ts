import {
  requirementAssetSelectable,
  type RequirementAsset,
} from '../shared/extensions/project-communications/requirements.ts';
import type { requirementContexts } from './requirement-contexts.ts';

export type RequirementContexts = Awaited<ReturnType<typeof requirementContexts>>;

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
    if (!current || (!requirementAssetSelectable(current) && requirementAssetSelectable(asset))) {
      files.set(key, sha && !asset.sha256 ? { ...asset, sha256: sha } : asset);
    } else if (current.mimeType === 'application/octet-stream' && asset.mimeType?.startsWith('image/') && sha) {
      // A verified original may be the only source of an image type for
      // extensionless uploads. The download still checks the pinned digest.
      files.set(key, { ...current, mimeType: asset.mimeType });
    }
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
