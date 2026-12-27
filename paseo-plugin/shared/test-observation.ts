import { z } from 'zod';

/** Read-only projection. Projects own identity, case semantics, scope and selection. */
export const TEST_OBSERVATION_PROTOCOL = 1;
export const testObservationMode = z.enum(['auto', 'enabled', 'disabled', 'unsupported']);
export type TestObservationMode = z.infer<typeof testObservationMode>;
const observationConfig = z.object({ tests: z.object({
  enabled: z.union([z.boolean(), z.literal('auto')]).optional(),
  adapter: z.literal('local-report-v1').optional(),
}).strict().optional() });
/** Only a known built-in reader is allowed. A typo must never enable a read. */
export function testModeFromConfig(observations: unknown): TestObservationMode {
  if (observations === undefined) return 'auto';
  const parsed = observationConfig.safeParse(observations);
  if (!parsed.success) return 'unsupported';
  const enabled = parsed.data.tests?.enabled;
  return enabled === false ? 'disabled' : enabled === true ? 'enabled' : 'auto';
}
const count = z.number().int().min(0).max(1_000_000_000);
const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/);
const head = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const time = z.iso.datetime({ offset: true });
const label = z.string().min(1).max(320).refine(text =>
  !/[\x00-\x1f\x7f\\\u202a-\u202e\u2066-\u2069]|(?:^|\s)(?:\/(?=\S)|[a-z]:\/)|:\/\/|(?:^|\/)\.\.(?:\/|$)/i.test(text));
const path = label.refine(value => value === '.' || value.split('/').every(part => part && part !== '.' && part !== '..'));
const repository = z.object({ path, head });
const uniquePaths = (items: Array<{ path: string }>) => new Set(items.map(r => r.path)).size === items.length;
const version = z.object({
  id: identifier, incomplete: z.boolean(),
  repositories: z.array(repository.extend({ dirty: z.boolean() })).max(32).refine(uniquePaths),
}).refine(v => v.incomplete || v.repositories.length > 0);
const counts = z.object({ passed: count, failed: count, skipped: count, not_run: count });
const envelope = z.object({ schema: z.literal('workbench.tests/v1'), provider: label.max(64) });
const localized = (limit: number) => z.object({ zh: label.max(limit).optional(), en: label.max(limit).optional() });
const methods = z.object({
  summary: localized(32).optional(),
  counts: localized(320).optional(),
  changes: localized(320).optional(),
  expectations: localized(320).optional(),
});
const unit = z.enum(['packages', 'cases', 'checks']);
const run = z.object({
  id: identifier, name: label, kind: z.enum(['tests', 'checks', 'command']),
  status: z.enum(['passed', 'failed', 'skipped', 'cancelled', 'running', 'infra_error', 'not_run', 'incomplete', 'unknown']),
  version, agent: identifier.nullable(), startedAt: time, finishedAt: time.nullable(), updatedAt: time.optional(),
  exitCode: z.number().int().nullable(), counts, examples: z.array(label).max(5),
  samples: z.array(label).max(3).optional(), evidence: path.optional(), note: label.optional(),
  workingDirectory: path.optional(),
  // Optional display metadata, never a source of status or case counts.
  target: z.object({ title: label.max(180), detail: label.max(160).optional(), unit: unit.optional() }).optional().catch(undefined),
}).refine(row => {
  if (row.status === 'running') return !row.finishedAt && row.exitCode === null;
  if (!row.finishedAt || row.exitCode === null || Date.parse(row.finishedAt) < Date.parse(row.startedAt)) return false;
  return row.status !== 'passed' || (row.exitCode === 0 && !row.counts.failed && !row.counts.not_run);
});
export const recentTests = envelope.extend({
  runs: z.array(run).max(40).refine(rows => new Set(rows.map(r => r.id)).size === rows.length),
});
const statistics = z.object({ total: count, seen: count, failed: count });
const validStats = (row: z.infer<typeof statistics>) => row.failed <= row.seen && row.seen <= row.total;
const scope = statistics.refine(validStats);
const change = z.object({
  name: label, status: z.enum(['passed', 'failed', 'skipped', 'not_run', 'missing']),
  change: z.enum(['added', 'modified']), run: identifier.nullable(),
}).refine(item => (item.status === 'missing') === (item.run === null));
const changes = z.object({
  added: scope, modified: scope, items: z.array(change).max(300),
  otherCount: count, otherFiles: z.array(path).max(20),
}).refine(c => {
  if (c.otherFiles.length > c.otherCount || new Set(c.items.map(i => i.name)).size !== c.items.length) return false;
  return (['added', 'modified'] as const).every(kind => {
    const items = c.items.filter(i => i.change === kind), s = c[kind];
    return items.filter(i => i.status === 'failed').length <= s.failed
      && items.filter(i => i.status === 'passed').length <= s.seen - s.failed
      && items.filter(i => i.status !== 'failed' && i.status !== 'passed').length <= s.total - s.seen;
  });
});
const expectation = statistics.extend({
  label, unit: z.enum(['files', 'cases', 'checks', 'packages']), missing: z.array(label).max(5),
  note: label.optional(),
}).refine(row => validStats(row) && row.missing.length <= row.total - row.seen);
export const testReview = envelope.extend({
  asOf: time, version, baseRef: label, bases: z.array(repository).max(32).refine(uniquePaths),
  scope: label, executions: count, counts, methods: methods.optional(),
  unit: unit.optional(),
  runId: identifier.optional().catch(undefined),
  changes: changes.nullish().transform(value => value ?? null),
  expectations: z.array(expectation).max(32).nullish().transform(value => value ?? null),
  limits: z.array(label).max(12).default([]),
}).refine(r => r.executions > 0 || !Object.values(r.counts).some(Boolean));

export type TestVersion = z.infer<typeof version>;
export type TestRun = z.infer<typeof run>;
export type TestReview = z.infer<typeof testReview>;
export type TestVersionMatch = 'current' | 'changed' | 'dirty' | 'unknown';
export type TestSource = {
  repository: string; provider: string;
  runs: Array<TestRun & { match: TestVersionMatch }>;
  review: (TestReview & { match: TestVersionMatch; newer: boolean; differentBase: boolean }) | null;
  invalid: Array<'recent' | 'review'>;
};
export type TestObservation = {
  workspaceId: string; instanceKey: string; sources: TestSource[]; truncated: boolean; discovered?: boolean;
};
