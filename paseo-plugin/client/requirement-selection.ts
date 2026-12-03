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
      assets: record.assets.filter(requirementAssetSelectable).map((asset) => asset.id),
    },
  };
}
export function removeRequirement(basket: RequirementBasket, key: string) {
  const next = { ...basket };
  delete next[key];
  return next;
}
export function changeRequirementPart(
  basket: RequirementBasket,
  record: RequirementDetail,
  part: 'body' | string,
): RequirementBasket {
  const key = requirementKey(requirementRef(record)),
    previous = basket[key];
  if (previous && previous.requirement.materialId !== record.materialId) return basket;
  const selection: RequirementSelection = {
    ...(previous?.selection || { ...requirementRef(record), materialId: record.materialId, body: false, assets: [] }),
  };
  if (part === 'body') {
    if (record.descriptionState !== 'ready' || !record.description.trim()) return basket;
    selection.body = !selection.body;
    if (selection.body)
      selection.assets = [
        ...new Set([
          ...selection.assets,
          ...record.assets
            .filter((asset) => asset.offset !== undefined && requirementAssetSelectable(asset))
            .map((asset) => asset.id),
        ]),
      ];
  } else {
    if (!record.assets.some((asset) => asset.id === part && requirementAssetSelectable(asset))) return basket;
    selection.assets = selection.assets.includes(part)
      ? selection.assets.filter((id) => id !== part)
      : [...selection.assets, part];
  }
  return selection.body || selection.assets.length
    ? { ...basket, [key]: { requirement: record, selection } }
    : removeRequirement(basket, key);
}
