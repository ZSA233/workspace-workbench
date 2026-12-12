import { installationPreview, installationHealth, skillProgress, skillDraft, reviewInput } from './skill-management.ts';
import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

const skillId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/);
const version = z.string().min(1).max(200).refine(value => value.trim() !== '' && value !== '.' && value !== '..' && !/[\u0000-\u001f\u007f]/u.test(value));
const toolIds = z.array(z.string().min(1).max(512)).max(64);
const adapters = z.array(z.string().min(1).max(128)).max(16).default([]);
const versionSummary = z.object({ version, name: z.string().min(1).max(240), toolIds, adapters });

export const communicationsSkillVersion = versionSummary.extend({
  id: skillId,
  description: z.string().max(2000).nullish(),
  instructions: z.string().min(1).max(48000),
  enabled: z.boolean(),
  available: z.boolean(),
  revision: z.number().int().nonnegative(),
});

export const communicationsSkillCatalog = z.object({
  protocolVersion: z.literal(1),
  items: z.array(communicationsSkillVersion.omit({ instructions: true }).extend({
    versions: z.array(versionSummary).max(32).default([]),
    hasMoreVersions: z.boolean().optional(),
  })).max(64),
});

export function parseCatalog(data: unknown) {
  const page = z.object({protocolVersion: z.literal(1), items: z.array(z.unknown()).max(64)}).parse(data);
  const items = page.items.flatMap(raw => {
    const item = communicationsSkillCatalog.shape.items.element.safeParse(raw);
    return item.success ? [item.data] : [];
  });
  if (new Set(items.map(item=>item.id)).size !== items.length) throw Error('skill_catalog_invalid');
  return { catalog: { protocolVersion: page.protocolVersion, items }, skipped: page.items.length - items.length };
}

const selection = z.object({ id: skillId, version, name: z.string().min(1).max(240), installed: z.boolean().optional() });
export const communicationsSkillSelections = z.object({
  revision: z.number().int().nonnegative(),
  items: z.array(selection).max(64),
});

const scope = z.object({ projectConfig: z.string().min(1), connectionRevision: z.number().int().positive() });
const reference = scope.extend({ id: skillId, version });
const request = scope.extend({ id: skillId, requestId: z.string().min(1).max(512) });
export const communicationsSkillsRpc = defineRpc({
  name: 'workspace.workbench.communications-skills',
  input: z.discriminatedUnion('action', [
    scope.extend({ action: z.literal('list') }),
    reference.extend({ action: z.literal('detail') }),
    reference.extend({ action: z.literal('select'), revision: z.number().int().nonnegative(),
      authorityDigest: installationPreview.shape.authorityDigest, installationRevision: installationPreview.shape.revision }),
    scope.extend({ action: z.literal('activity') }),
    request.extend({ action: z.literal('receipt') }),
    request.extend({ action: z.literal('review'), review: reviewInput }),
    scope.extend({ action: z.literal('remove'), id: skillId, revision: z.number().int().nonnegative() }),
  ]),
  output: z.object({
    catalog: communicationsSkillCatalog.optional(),
    detail: communicationsSkillVersion.optional(),
    selections: communicationsSkillSelections.optional(),
    preview: installationPreview.optional(), previewError: z.string().optional(),
    health: z.array(installationHealth).optional(), skipped: z.number().optional(),
    activity: z.array(skillProgress).optional(), progress: skillProgress.optional(), draft: skillDraft.optional(),
    catalogUnavailable: z.boolean().optional(),
  }),
});
