import { skillResource } from '../../shared/skill-management.ts';
import { z } from 'zod';

export const bridgeText = z.string().min(1).max(512);
export const bridgeObject = z.record(z.string(), z.unknown());
const tool = z.object({
  id: bridgeText, name: bridgeText, description: z.string().nullish(), inputSchema: bridgeObject, readOnly: z.boolean(),
  effect: z.enum(['read','draft','write']).optional(), scopes: z.array(skillResource).nullish(),
  version: bridgeText, revision: z.number().int().nonnegative(),
});
export const bridgeProjection = z.object({ tools: z.array(tool).max(64), resources: z.array(skillResource).nullish() });
export const skillGrant = bridgeProjection.extend({
  installationId: bridgeText, revision: z.number().int().positive(), consumerId: bridgeText, skillId: bridgeText, version: bridgeText,
  enabled: z.boolean(), available: z.boolean().optional(), unavailableReason: z.string().nullish(), authorityDigest: bridgeText.optional(),
});
export function communicationsSkillPath(id: string) { return 'agent/skills/' + encodeURIComponent(id); }
