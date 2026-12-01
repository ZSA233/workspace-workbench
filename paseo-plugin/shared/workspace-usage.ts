import { z } from 'zod';
import type { WorkspaceSource } from './workspace-lineage.ts';

export const workspacePurposeSchema = z.enum(['development', 'test-integration', 'diagnostic']);
export type WorkspacePurpose = z.infer<typeof workspacePurposeSchema>;
/** Optional on existing creation calls. Source IDs are frozen to instances before journaling. */
export const workspaceUsageInput = {
  purpose: workspacePurposeSchema.optional(),
  requirementWorkspaceIds: z.array(z.string().trim().min(1)).max(32).optional(),
};
export type WorkspaceUsage = {
  version: 1;
  purpose: WorkspacePurpose;
  requirements: WorkspaceSource[];
  recordedAt: string;
};
export type WorkspaceContribution = {
  /** Commits made on this carrier, excluding patches already returned to a requirement source. */
  unattributed: Array<{ repositoryId: string; sha: string }>;
  issues: string[];
};
export const purposeLabels: Record<WorkspacePurpose, string> = {
  development: '需求开发', 'test-integration': '测试集成', diagnostic: '排查验证',
};
export function readWorkspaceUsage(value: unknown): WorkspaceUsage | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as WorkspaceUsage;
  if (v.version !== 1 || !workspacePurposeSchema.safeParse(v.purpose).success || !Array.isArray(v.requirements)
    || v.requirements.some(r => !r || typeof r.id !== 'string' || !r.id || typeof r.instanceKey !== 'string' || !r.instanceKey || typeof r.displayName !== 'string')) return undefined;
  return v;
}
export const isIntegrationCarrier = (usage: WorkspaceUsage | undefined) => !!usage && usage.purpose !== 'development';

export type WorkflowSettings = { repositories?:Array<{id:string;path:string;name:string}>; revision: string; enabled: boolean; testBranches: Record<string, string> };
export const workflowSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  testBranches: z.record(z.string(), z.string().trim().min(1).max(512)).default({}),
});
export type WorkflowAdvisory = { code: string; message: string; repositoryId?: string; commits?: string[]; requirementWorkspaceIds?: string[] };
