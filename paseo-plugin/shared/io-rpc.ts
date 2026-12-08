import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';
export const ioActivityRpc = defineRpc({ name: 'workspace.workbench.io-activity', input: z.object({ projectConfig: z.string(), scope: z.enum(['project', 'host']).default('project'), minutes: z.number().int().min(1).max(1440).default(15), action: z.enum(['snapshot', 'settings', 'export']).default('snapshot'), settings: z.object({ enabled: z.boolean(), retentionDays: z.number(), maxBytes: z.number(), detailUntil: z.number() }).optional() }), output: z.unknown() });
