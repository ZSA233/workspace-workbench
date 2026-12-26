import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

export const usageScopes = ['host', 'project', 'workspace', 'session'] as const;
export type UsageScope = (typeof usageScopes)[number];
export const dimensions = ['project', 'workspace', 'session', 'model', 'provider', 'vendor'] as const;
export type Dimension = (typeof dimensions)[number];
const key = z.string().min(1).max(1024);
const time = z.number().int().min(0).max(8640000000000000);
const input = z
  .object({
    projectConfig: key,
    scope: z.enum(usageScopes).optional(),
    action: z.enum(['overview', 'query', 'models', 'history', 'refresh']),
    from: time,
    to: time,
    zone: z.string().min(1).max(100),
    filters: z.partialRecord(z.enum(dimensions), key).optional(),
    agentId: key.optional(),
    workspaceId: key.optional(),
    group: z.enum(dimensions).optional(),
    interval: z.enum(['hour', 'day', 'month']).optional(),
    offset: z.number().int().min(0).max(1_000_000).optional(),
    quotaKey: key.optional(),
  })
  .refine((q) => q.from < q.to);
export type UsageInput = z.infer<typeof input>;
const totals = z.object({
  input: z.number(),
  output: z.number(),
  read: z.number().nullable(),
  write: z.number().nullable(),
  reason: z.number().nullable(),
});
const row = totals.extend({ key: z.string(), label: z.string() });
export type Totals = z.infer<typeof totals>;
export type UsageRow = z.infer<typeof row>;
export const count = (r: Totals) => r.input + r.output;
export function compact(n: number | null | undefined) {
  if (n == null) return '—';
  if (n < 10000) return n.toLocaleString();
  return n >= 1e8 ? (n / 1e8).toFixed(2) + '亿' : (n / 1e6).toFixed(2) + 'M';
}
const quota = z.object({
  key: z.string(),
  account: z.string(),
  provider: z.string(),
  plan: z.string(),
  label: z.string(),
  at: z.number(),
  reset: z.number().nullable(),
  remaining: z.number().nullable(),
  unit: z.string(),
  stable: z.boolean(),
  status: z.string(),
});
export type Quota = z.infer<typeof quota>;
const issue = z.object({
  provider: z.enum(['codex', 'opencode', 'paseo']),
  code: z.enum([
    'pending-session',
    'backfill',
    'partial',
    'waiting',
    'identity',
    'missing',
    'changed',
    'read',
    'discovery',
  ]),
  count: z.number().int().positive(),
});
export type UsageIssue = z.infer<typeof issue>;
const output = z.object({
  total: totals,
  rows: z.array(row),
  trend: z.array(row),
  more: z.boolean(),
  quotas: z.array(quota),
  history: z.array(quota),
  session: z.number().nullable(),
  workspace: z.number().nullable(),
  sessionKey: z.string().optional(),
  workspaceKey: z.string().optional(),
  updated: z.number(),
  pending: z.number(),
  errors: z.number(),
  unsupported: z.array(z.string()),
  issues: z.array(issue).optional(),
  indexed: z.number(),
  quotaStatus: z.string(),
});
export type UsageResult = z.infer<typeof output>;
export const usageRpc = defineRpc({ name: 'workspace.workbench.usage', input, output });
