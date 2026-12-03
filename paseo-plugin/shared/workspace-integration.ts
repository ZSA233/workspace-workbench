import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

export const integrationActions = ['capabilities', 'list', 'start', 'status', 'continue', 'apply', 'cancel', 'cleanup', 'read-file', 'write-file', 'history'] as const;
export const integrationRequest = z.object({
  action: z.enum(integrationActions),
  operationId: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  requestId: z.string().min(1).max(200).optional(),
  workspaceId: z.string().min(1).optional(), instanceKey: z.string().min(1).optional(),
  sources: z.array(z.object({ id: z.string().min(1), instanceKey: z.string().min(1) })).min(1).max(8).optional(),
  repositories: z.array(z.string().min(1)).min(1).max(32).optional(),
  registerOnly: z.boolean().optional(),
  repositoryId: z.string().min(1).optional(), path: z.string().min(1).max(4096).optional(),
  content: z.string().max(524288).optional(), revision: z.string().optional(),
  sourceAgentId: z.string().min(1).optional(), limit: z.number().int().min(1).max(100).default(20),
  cursor: z.object({ epoch: z.string(), seq: z.number().int() }).optional(),
});
export const workspaceIntegration = defineRpc({
  name: 'workspace.workbench.integration',
  input: integrationRequest.extend({ projectConfig: z.string().min(1), token: z.string().min(1).optional(), agentId: z.string().min(1).optional(), hostWorkspaceId: z.string().min(1).optional() }),
  output: z.object({ ok: z.boolean(), result: z.unknown().optional(), error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }).optional() }),
});
export type IntegrationRequest = z.infer<typeof integrationRequest>;
export type IntegrationSession = { agentId: string; hostWorkspaceId: string; name: string };
export type IntegrationSource = { id: string; instanceKey: string; displayName: string; sessions: IntegrationSession[] };
export type IntegrationRepository = {
  id: string; sourcePath: string; commonDir: string; targetPath: string; targetBranch: string; targetHead: string;
  stagePath: string; resultRef: string; resultHead?: string;
  sources: Array<{ workspaceId: string; head: string; ref: string }>;
  nextSource: number; pendingSource?: number;
  state: 'pending' | 'merging' | 'conflict' | 'ready' | 'applying' | 'applied';
  conflicts: string[]; editablePaths: string[]; cleaned?: boolean;
};
export type IntegrationRecord = {
  version: 1; operationId: string; requestId: string; identity: string; configPath: string;
  owner: IntegrationSession; workspaceId: string; instanceKey: string; displayName: string;
  sources: IntegrationSource[]; repositories: IntegrationRepository[]; registerOnly: boolean;
  state: 'preparing' | 'conflict' | 'ready' | 'applying' | 'completed' | 'cancelled' | 'interrupted';
  createdAt: string; updatedAt: string; error?: string; cancelRequested?: boolean;
};
