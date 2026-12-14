import { groupGrant, resourceFieldMap, resourceActions } from './project-resources.ts';
import type { TopicContentEntry } from './topic-content.ts';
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
  fieldMap: resourceFieldMap,
  projectKey: z.string().max(96).optional(),
  instructions: z.string().max(4000).optional(),
  skillVersion: z.string().max(100).optional(),
  groupGrants: z.array(groupGrant).max(256).optional(),
  statuses: z.array(z.string().min(1).max(100)).min(1).max(32),
});
export type RequirementBinding = z.infer<typeof requirementBindingSchema>;
export const requirementSourceSchema = requirementBindingSchema.extend({
  fingerprint: digest,
  accessRevision: z.number().int().nonnegative().optional(),
});
export type RequirementSource = z.infer<typeof requirementSourceSchema>;
export type RequirementSources = {
  recent?: { at: number; items: { title: string; status: string }[] };
  accessPolicyVersion?: 1;
  state: 'ready' | 'unconfigured' | 'unavailable';
  items: RequirementSource[];
  selected?: RequirementSource;
  revision: number;
  linked?: string[];
};
export const requirementAssetSchema = z.object({
  id: digest,
  resourceId: z.string().max(512),
  contextId: z.string().optional(),
  messageKey: digest.optional(),
  fieldId: id,
  name: z.string().max(512),
  state: z.string(),
  mimeType: z.string().max(128).optional(),
  size: z.number().int().nonnegative().optional(),
  sha256: digest.optional(),
  offset: z.number().int().nonnegative().optional(),
});
export type RequirementAsset = z.infer<typeof requirementAssetSchema>;
export type RequirementOriginal = {
  mimeType: string;
  base64: string;
  size: number;
  preview: 'image' | 'video' | 'text' | 'pdf' | 'file';
  textPreview?: string;
  truncated?: boolean;
};
export const contextMessageSchema = z.object({
  key: digest,
  origin: z.enum(['group', 'direct']).optional(),
  linkedAssetIds: z.array(digest).optional(),
  id: z.string().min(1),
  version: z.string().min(1),
  createdAt: z.number().nonnegative(),
  sourceId: z.string(),
  sourceAccountId: z.string(),
  channelId: z.string(),
  contextId: z.string(),
  anchorId: z.string(),
  sender: z.string(),
  senderId: z.string().optional(),
  text: z.string().max(120000),
});
export type ContextMessage = z.infer<typeof contextMessageSchema>;
export const requirementDetailSchema = z.object({
  id,
  source: requirementSourceSchema,
  title: z.string().max(4096),
  description: z.string().max(120000),
  descriptionState: z.string(),
  createdAt: z.string().optional(),
  contentDigest: digest.optional(),
  notes: z.string().optional(),
  notesReadOnly: z.literal(true).optional(),
  reporter: z.string().optional(),
  number: z.string().optional(),
  messages: z.array(contextMessageSchema).optional(),
  contextError: z.boolean().optional(),
  status: z.string(),
  effectiveStatus: z.string(),
  releasedAt: z.number().int().positive().optional(),
  archivedAt: z.number().int().positive().optional(),
  priority: z.string(),
  updatedAt: z.number().nonnegative(),
  assets: z.array(requirementAssetSchema),
  materialId: digest,
  tableMaterialId: digest.optional(),
});
export type RequirementDetail = z.infer<typeof requirementDetailSchema>;
export const requirementViews = ['当前需求', '最近上线', '已归档', '全部需求'] as const;
export type RequirementView = (typeof requirementViews)[number];
export function inRequirementView(
  row: Pick<RequirementDetail, 'effectiveStatus' | 'releasedAt' | 'archivedAt'>,
  view: RequirementView,
  now = Date.now(),
) {
  const released = row.effectiveStatus === '已上线';
  switch (view) {
    case '全部需求': return true;
    case '最近上线': return released && !!row.releasedAt && row.releasedAt <= now && now - row.releasedAt < 30 * 86400000;
    case '已归档': return released && !!row.archivedAt;
    case '当前需求': return !released || !row.archivedAt;
  }
}
export type RequirementPage = { items: RequirementDetail[]; next?: string };
export const requirementRefSchema = z.object({ bindingId: id, fingerprint: digest, recordId: id });
export type RequirementRef = z.infer<typeof requirementRefSchema>;
export const requirementSelectionSchema = requirementRefSchema.extend({
  materialId: digest,
  body: z.boolean(),
  editedText: z.string().max(120000).optional(),
  messages: z.array(digest).max(100).optional(),
  messageEdits: z.record(digest, z.string().max(120000)).optional(),
  assets: z.array(digest).max(20),
});
export type RequirementSelection = z.infer<typeof requirementSelectionSchema>;
export type SelectedRequirement = { requirement: RequirementDetail; selection: RequirementSelection };
export type RequirementBasket = Record<string, SelectedRequirement>;
export const maxStatusBatch = 20;
export const requirementActions = [
  ...resourceActions,
  z.object({ action: z.literal('requirements.sources') }),
  z.object({ action: z.literal('requirements.operations') }),
  z.object({
    action: z.literal('requirements.bind'),
    source: requirementSourceSchema,
    revision: z.number().int().nonnegative(),
  }),
  z.object({
    action: z.literal('requirements.list'),
    view: z.enum(requirementViews).optional(),
    source: requirementRefSchema.omit({ recordId: true }).optional(),
    query: z.string().max(500),
    status: z.string().max(100),
    cursor: z.string().max(4096).optional(),
  }),
  requirementRefSchema.extend({
    action: z.literal('requirements.read'),
    contexts: z.boolean().optional(),
    tableMaterialId: digest.optional(),
  }),
  requirementSelectionSchema.extend({ action: z.literal('requirements.capture') }),
  requirementSelectionSchema.extend({
    action: z.literal('requirements.asset'),
    assetId: digest,
    part: z.enum(['original', 'video-preview']).optional(),
  }),
  requirementRefSchema.extend({ action: z.literal('requirements.history'), cursor: z.string().max(512).optional() }),
  z.object({
    action: z.literal('requirements.update'),
    records: z
      .array(requirementRefSchema.extend({ expectedDigest: digest.optional() }))
      .min(1)
      .max(maxStatusBatch),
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
    submissionState?: 'not_submitted';
    error?: string;
    observedStatus?: string;
  }>;
};
// A mapping revision can change while a receipt is outstanding. Keep the
// fence on the binding and row even if the display fingerprint changes.
export function pendingRequirementWrite(updates: RequirementUpdate[], records: RequirementRef[]) {
  const key = (ref: RequirementRef) => JSON.stringify([ref.bindingId, ref.recordId]);
  const selected = new Set(records.map(key));
  return updates.some((update) =>
    update.items.some((item) => (item.state === 'pending' || item.state === 'uncertain') && selected.has(key(item.ref))),
  );
}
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
export function requirementMaterialStatus(r: RequirementDetail) {
  return `原表状态：${r.effectiveStatus}${r.status ? '' : '（未填写）'}${r.priority ? ' · 优先级：' + r.priority : ''}`;
}
export function requirementMaterialText({ requirement: r, selection }: SelectedRequirement) {
  return [
    requirementMaterialHeader(r),
    requirementMaterialStatus(r),
    selection.body ? (selection.editedText ?? [r.description, r.notes].filter(Boolean).join('\n')) : '',
    ...r.assets
      .filter((asset) => selection.assets.includes(asset.id))
      .map((asset) => (asset.offset === undefined ? '附件：' : '正文图片：') + asset.name),
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function includedMessages({ requirement, selection }: SelectedRequirement): TopicContentEntry[] {
  return (requirement.messages || [])
    .filter((m) => selection.messages?.includes(m.key))
    .map((m) => ({
      topicId: 'requirement:' + m.key,
      message: { ...m, assets: [] },
      includeText: true,
      editedText: selection.messageEdits?.[m.key],
    }));
}
export function requirementUrl(source: Pick<RequirementSource, 'targetId' | 'tableId'>) {
  return (
    'https://alidocs.dingtalk.com/i/nodes/' +
    encodeURIComponent(source.targetId) +
    '?' +
    new URLSearchParams({ tableId: source.tableId })
  );
}
