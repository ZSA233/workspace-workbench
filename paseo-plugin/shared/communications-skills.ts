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

const selection = z.object({ id: skillId, version, name: z.string().min(1).max(240), installed: z.boolean().optional() });
export const communicationsSkillSelections = z.object({
  revision: z.number().int().nonnegative(),
  items: z.array(selection).max(64),
});

const scope = z.object({ projectConfig: z.string().min(1), connectionRevision: z.number().int().positive() });
const reference = scope.extend({ id: skillId, version });
export const communicationsSkillsRpc = defineRpc({
  name: 'workspace.workbench.communications-skills',
  input: z.discriminatedUnion('action', [
    scope.extend({ action: z.literal('list') }),
    reference.extend({ action: z.literal('detail') }),
    reference.extend({ action: z.literal('select'), revision: z.number().int().nonnegative() }),
    scope.extend({ action: z.literal('remove'), id: skillId, revision: z.number().int().nonnegative() }),
  ]),
  output: z.object({
    catalog: communicationsSkillCatalog.optional(),
    detail: communicationsSkillVersion.optional(),
    selections: communicationsSkillSelections.optional(),
    catalogUnavailable: z.boolean().optional(),
  }),
});
