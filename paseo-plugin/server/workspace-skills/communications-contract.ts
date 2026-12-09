import { z } from 'zod';

export const bridgeText = z.string().min(1).max(512);
export const bridgeObject = z.record(z.string(), z.unknown());
const tool = z.object({
  id: bridgeText, name: bridgeText, description: z.string().optional(), inputSchema: bridgeObject, readOnly: z.boolean(),
  version: bridgeText, revision: z.number().int().nonnegative(),
});
export const bridgeProjection = z.object({ tools: z.array(tool).max(64), resources: z.unknown() });
export const skillGrant = bridgeProjection.extend({
  installationId: bridgeText, revision: z.number().int().positive(), consumerId: bridgeText, skillId: bridgeText, version: bridgeText,
  enabled: z.boolean(),
});
export function communicationsSkillPath(id: string) { return 'agent/skills/' + encodeURIComponent(id); }
