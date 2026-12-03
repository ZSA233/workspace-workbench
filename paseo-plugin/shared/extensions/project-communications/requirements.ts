import { z } from 'zod';
import { selectableArchiveArtifact } from '../../artifact-limits.ts';
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const requirementBindingSchema = z.object({
  id,
  name: z.string().max(120),
  libraryId: z.string(),
  sourceId: z.string(),
  sourceAccountId: z.string(),
  targetId: id,
  tableId: id,
  kind: z.literal('table'),
  enabled: z.boolean(),
  revision: z.number().int().positive(),
  fieldMap: z.object({ title: id, description: id, status: id, priority: id.optional(), attachments: id.optional() }),
  statuses: z.array(z.string().min(1).max(100)).min(1).max(32),
});
export type RequirementBinding = z.infer<typeof requirementBindingSchema>;
export const requirementSourceSchema = requirementBindingSchema.extend({ fingerprint: digest });
export type RequirementSource = z.infer<typeof requirementSourceSchema>;
export type RequirementSources = {
  state: 'ready' | 'unconfigured' | 'unavailable';
  items: RequirementSource[];
  selected?: RequirementSource;
  revision: number;
};
export const requirementAssetSchema = z.object({
  id: digest,
  resourceId: z.string().max(128),
  fieldId: id,
  name: z.string().max(512),
  state: z.string(),
  mimeType: z.string().max(128).optional(),
  size: z.number().int().nonnegative().optional(),
  sha256: digest.optional(),
  offset: z.number().int().nonnegative().optional(),
});
export type RequirementAsset = z.infer<typeof requirementAssetSchema>;
export const requirementDetailSchema = z.object({
  id,
  source: requirementSourceSchema,
  title: z.string().max(4096),
  description: z.string().max(120000),
  descriptionState: z.string(),
  status: z.string(),
  effectiveStatus: z.string(),
  priority: z.string(),
  updatedAt: z.number().nonnegative(),
  assets: z.array(requirementAssetSchema).max(128),
  materialId: digest,
});
export type RequirementDetail = z.infer<typeof requirementDetailSchema>;
export type RequirementPage = { items: RequirementDetail[]; next?: string };
export const requirementRefSchema = z.object({ bindingId: id, fingerprint: digest, recordId: id });
export type RequirementRef = z.infer<typeof requirementRefSchema>;
export const requirementSelectionSchema = requirementRefSchema.extend({
  materialId: digest,
  body: z.boolean(),
  assets: z.array(digest).max(20),
});
export type RequirementSelection = z.infer<typeof requirementSelectionSchema>;
export type SelectedRequirement = { requirement: RequirementDetail; selection: RequirementSelection };
export type RequirementBasket = Record<string, SelectedRequirement>;
export const requirementActions = [
  z.object({ action: z.literal('requirements.sources') }),
  z.object({ action: z.literal('requirements.operations') }),
  z.object({ action: z.literal('requirements.bind'), source: requirementSourceSchema, revision: z.number().int().nonnegative() }),
  z.object({
    action: z.literal('requirements.list'),
    query: z.string().max(500),
    status: z.string().max(100),
    cursor: z.string().max(4096).optional(),
  }),
  requirementRefSchema.extend({ action: z.literal('requirements.read') }),
  requirementSelectionSchema.extend({ action: z.literal('requirements.capture') }),
  requirementSelectionSchema.extend({ action: z.literal('requirements.asset'), assetId: digest }),
  requirementRefSchema.extend({ action: z.literal('requirements.history'), cursor: z.string().max(512).optional() }),
  z.object({
    action: z.literal('requirements.update'),
    records: z.array(requirementRefSchema).min(1).max(20),
    status: z.string().min(1).max(100),
    requestId: z.string().uuid(),
  }),
  z.object({ action: z.literal('requirements.operation'), requestId: z.string().uuid() }),
] as const;
export type RequirementUpdate = {
  requestId: string;
  status: string;
  state: 'pending' | 'verified' | 'failed' | 'uncertain';
  items: Array<{
    ref: RequirementRef;
    state: 'pending' | 'verified' | 'failed' | 'uncertain';
    operationId: string;
    error?: string;
    observedStatus?: string;
  }>;
};
export function requirementKey(value: RequirementRef) {
  return JSON.stringify([value.bindingId, value.fingerprint, value.recordId]);
}
export function requirementRef(value: RequirementDetail): RequirementRef {
  return { bindingId: value.source.id, fingerprint: value.source.fingerprint, recordId: value.id };
}
export function requirementTitle(value: Pick<RequirementDetail, 'title' | 'description' | 'id'>) {
  return value.title.trim() || value.description.trim().split('\n')[0]?.slice(0, 80) || '未命名需求 · ' + value.id;
}
export function requirementAssetSelectable(asset: RequirementAsset) {
  return asset.state === 'ready' && selectableArchiveArtifact(asset.mimeType || 'application/octet-stream', asset.size);
}
export function requirementAttention(status: string): 'active' | 'done' | 'normal' {
  return ['进行中', '处理中'].includes(status) ? 'active' : ['已上线', '已完成'].includes(status) ? 'done' : 'normal';
}
export function requirementMaterialHeader(r: RequirementDetail) {
  return [
    '需求 · ' + (r.title.trim() || '未命名需求 · ' + r.id),
    `来源：${r.source.name} · ${r.source.libraryId} · ${r.source.sourceAccountId}\n表：${r.source.targetId}/${r.source.tableId} · 记录：${r.id}`,
  ].join('\n\n');
}
export function requirementMaterialText({ requirement: r, selection }: SelectedRequirement) {
  return [
    requirementMaterialHeader(r),
    `原表状态：${r.effectiveStatus}${r.status ? '' : '（未填写）'}${r.priority ? ' · 优先级：' + r.priority : ''}`,
    selection.body ? r.description : '',
    ...r.assets
      .filter((asset) => selection.assets.includes(asset.id))
      .map((asset) => (asset.offset === undefined ? '附件：' : '正文图片：') + asset.name),
  ]
    .filter(Boolean)
    .join('\n\n');
}
