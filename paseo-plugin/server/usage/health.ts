import type { DatabaseSync } from 'node:sqlite';
import type { UsageIssue } from '../../shared/usage.ts';
import type { scopeWhere } from './selection.ts';

export type ReadFailure = 'identity' | 'changed' | 'missing' | 'read';

export function readFailure(error: unknown): ReadFailure {
  if (error instanceof Error) {
    if (error.message === 'usage_identity_mismatch' || error.message === 'usage_untrusted_path') return 'identity';
    if (error.message === 'usage_file_changed') return 'changed';
    if (error.message === 'usage_not_ready' || (error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
  }
  return 'read';
}

// Summarize the same scope as the totals. Keep failure details transient and
// return fixed codes only, never source paths, identifiers or exception text.
export function usageHealth(
  db: DatabaseSync,
  scope: ReturnType<typeof scopeWhere>,
  enabled: string,
  discoveryError: boolean,
  failures: ReadonlyMap<string, ReadFailure>,
) {
  const from = 'FROM usage_sessions s JOIN usage_sync_state u ON u.sid=s.id WHERE ' + scope.where + enabled;
  const totals = db
    .prepare(
      `SELECT sum(status IN ('pending','updating')) pending,
      sum(status IN ('partial','error')) errors, sum(status IN ('partial','ready','updating')) loaded,
      max(updated) updated ${from}`,
    )
    .get(...scope.params)!;
  const unsupported = new Set<string>();
  const issues = new Map<string, UsageIssue>();
  const add = (provider: UsageIssue['provider'], code: UsageIssue['code']) => {
    const key = provider + '/' + code;
    const current = issues.get(key);
    if (current) current.count++;
    else issues.set(key, { provider, code, count: 1 });
  };
  if (discoveryError) add('paseo', 'discovery');
  const rows = db.prepare(`SELECT provider, u.sid, status,
    CASE WHEN provider='opencode' AND status='partial' THEN
      (SELECT CASE WHEN json_valid(state) THEN json_array_length(state,'$.pending') END FROM usage_sources WHERE sid=s.id)
    END waiting ${from} AND status<>'ready'`);
  for (const { provider, sid, status, waiting } of rows.iterate(...scope.params)) {
    if (status === 'unsupported') unsupported.add(String(provider));
    if (provider !== 'codex' && provider !== 'opencode') continue;
    if (status === 'error') add(provider, failures.get(String(sid)) || 'read');
    if (status === 'partial') add(provider, waiting ? 'waiting' : 'partial');
    if (status === 'pending' || status === 'updating')
      add(provider, String(sid).startsWith(provider + ':pending:') ? 'pending-session' : 'backfill');
  }
  return {
    updated: Number(totals.updated),
    errors: Number(totals.errors) + Number(discoveryError),
    pending: Number(totals.pending),
    indexed: Number(totals.loaded),
    unsupported: [...unsupported],
    ...(issues.size ? { issues: [...issues.values()] } : {}),
  };
}
