import {
  requirementAssetSelectable,
  requirementKey,
  requirementRef,
  type RequirementBasket,
  type RequirementDetail,
  type RequirementSelection,
} from '../shared/extensions/project-communications/requirements.ts';
export function selectedRequirement(record: RequirementDetail) {
  return {
    requirement: record,
    selection: {
      ...requirementRef(record),
      materialId: record.materialId,
      body: record.descriptionState === 'ready' && Boolean(record.description.trim()),
      assets: record.assets
        .filter(
          (asset) =>
            !asset.contextId &&
            (asset.offset !== undefined || asset.mimeType?.startsWith('image/')) &&
            requirementAssetSelectable(asset),
        )
        .map((asset) => asset.id),
    },
  };
}
export function removeRequirement(basket: RequirementBasket, key: string) {
  const next = { ...basket };
  delete next[key];
  return next;
}

// Selecting rows for status/notification never depends on a successful
// original download, the presence of body text, or a session's material cap.
export function toggleRequirementRows(basket: RequirementBasket, rows: RequirementDetail[]): RequirementBasket {
  const next = { ...basket };
  const remove = rows.every((row) => basket[requirementKey(requirementRef(row))]);
  for (const row of rows) {
    const key = requirementKey(requirementRef(row));
    if (remove) delete next[key];
    else next[key] ??= selectedRequirement(row);
  }
  return next;
}
export function sendableRequirements(basket: RequirementBasket): RequirementBasket {
  return Object.fromEntries(
    Object.entries(basket).filter(
      ([, { selection }]) => selection.body || selection.assets.length || selection.messages?.length,
    ),
  );
}
export function changeRequirementPart(
  basket: RequirementBasket,
  record: RequirementDetail,
  part: 'body' | string,
): RequirementBasket {
  const key = requirementKey(requirementRef(record)),
    previous = basket[key];
  if (
    previous &&
    previous.requirement.materialId !== record.materialId &&
    (previous.requirement.materialId !== record.tableMaterialId ||
      previous.selection.assets.some((id) => !record.assets.some((asset) => asset.id === id)))
  )
    return basket;
  const selection: RequirementSelection = {
    ...(previous?.selection || { ...requirementRef(record), materialId: record.materialId, body: false, assets: [] }),
    materialId: record.materialId,
  };
  if (part === 'body') {
    if (record.descriptionState !== 'ready' || !record.description.trim()) return basket;
    selection.body = !selection.body;
    if (!selection.body) delete selection.editedText;
    if (selection.body)
      selection.assets = [
        ...new Set([
          ...selection.assets,
          ...record.assets
            .filter((asset) => asset.offset !== undefined && requirementAssetSelectable(asset))
            .map((asset) => asset.id),
        ]),
      ];
  } else if (part.startsWith('message:')) {
    const id = part.slice(8);
    if (!record.messages?.some((m) => m.key === id && m.text.trim())) return basket;
    const keys = selection.messages || [];
    selection.messages = keys.includes(id) ? keys.filter((k) => k !== id) : [...keys, id];
    if (selection.messageEdits && !selection.messages.includes(id)) {
      selection.messageEdits = { ...selection.messageEdits };
      delete selection.messageEdits[id];
    }
  } else {
    if (!record.assets.some((asset) => asset.id === part && requirementAssetSelectable(asset))) return basket;
    selection.assets = selection.assets.includes(part)
      ? selection.assets.filter((id) => id !== part)
      : [...selection.assets, part];
  }
  return selection.body || selection.assets.length || selection.messages?.length
    ? { ...basket, [key]: { requirement: record, selection } }
    : removeRequirement(basket, key);
}
