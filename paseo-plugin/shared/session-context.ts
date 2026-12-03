import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';
export const agentContextQuery = defineRpc({ name: 'workspace.workbench.agent_context', input: z.object({ projectConfig: z.string().trim().min(1), agentId: z.string().trim().min(1) }), output: z.object({ ok: z.boolean(), available: z.boolean(), reason: z.enum(['not_injected', 'mismatched', 'ready', 'revoked']).optional() }) });
