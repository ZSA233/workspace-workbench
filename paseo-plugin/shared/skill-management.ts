import { z } from 'zod';

const id = z.string().min(1).max(512);
const name = z.string().nullish();
// Only public binding metadata may cross into the panel or tool response.
export const skillResource = z.object({
  toolId: name, name, bindingId: name, bindingName: name, libraryId: name, sourceId: name, sourceAccountId: name,
  connectionId: name, kind: name, nodeId: name, folderId: name, targetId: name, tableId: name, formId: name,
  canRead: z.boolean().optional(), canCreate: z.boolean().optional(), canEdit: z.boolean().optional(),
});
export const installationPreview = z.object({
  consumerId: id, skillId: id, version: id, revision: z.number().int().nonnegative(),
  available: z.literal(true), authorityDigest: id,
  tools: z.array(z.object({ id, name, description: name, effect: z.enum(['read','draft','write']),
    scopes: z.array(skillResource).nullish() })).max(64),
  resources: z.array(skillResource).nullish(),
});
export const installationHealth = z.object({
  id, state: z.enum(['ready','changed','inactive','unknown','damaged']), reason: name,
});
export const draftIdentity = z.object({ itemId: id, itemVersion: z.number().int().positive(), sha256: z.string().regex(/^[0-9a-f]{64}$/) });
export const reviewInput = draftIdentity.extend({
  decision: z.enum(['publish','discard','edit']), title: z.string().optional(), content: z.string().optional(),
});
export const skillDraft = draftIdentity.extend({
  title: z.string().nullish(), content: z.string(), operation: id, bindingId: id, state: id, runId: id,
  invocationState: name, awaitingReview: z.boolean().optional(), submissionState: name,
});
export const skillProgress = z.object({
  id, version: id, requestId: id, toolId: id, state: id, submissionState: name, updatedAt: z.number(),
  completed: z.boolean(), restricted: z.boolean().optional(), awaitingReview: z.boolean().optional(),
  itemState: name, error: name, actionPending: name,
});
export type SkillProgress = z.infer<typeof skillProgress>;
export type SkillDraft = z.infer<typeof skillDraft>;
export type ReviewInput = z.infer<typeof reviewInput>;
export type InstallationPreview = z.infer<typeof installationPreview>;
