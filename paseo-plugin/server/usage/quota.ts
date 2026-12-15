import type { PaseoApi } from '@getpaseo/usage-client';
import { createHash } from 'node:crypto';
import type { Quota } from '../../shared/usage.ts';
import type { UsageStore } from './store.ts';
export const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const title = (id: string, label: string) => (id === 'weekly' ? '每周' : id === 'five_hour' ? '5 小时' : label);
type Window = {
  id: string;
  label: string;
  remainingPct?: number | null;
  usedPct?: number | null;
  resetsAt?: string | null;
  remaining?: number | null;
  unit?: string;
};
type Report = { status: string; planLabel?: string | null; windows?: Window[]; balances?: Window[] };
export function normalize(id: string, provider: string, report: Report, at: number, stable: boolean): Quota[] {
  const identity = digest(id),
    account = stable ? '账号 ' + identity.slice(0, 6) : '当前报告';
  const windows = [...(report.windows || []), ...(report.balances || [])];
  if (!windows.length) windows.push({ id: 'unknown', label: '额度' });
  return windows.map((w) => ({
    provider,
    account,
    key: identity + ':' + w.id,
    at,
    stable,
    status: report.status,
    plan: report.planLabel || '',
    label: title(w.id, w.label),
    remaining: w.remaining ?? w.remainingPct ?? (w.usedPct == null ? null : Math.max(0, 100 - w.usedPct)),
    unit: w.unit || '%',
    reset: Date.parse(w.resetsAt || '') || null,
  }));
}
// Only link account-scoped telemetry to a verified host window. Never infer an account from a label.
export function historical(account: string | undefined, at: number, limits: any, current: Quota[]) {
  const out: Quota[] = [];
  if (!account || !limits || limits.limit_id !== 'codex') return out;
  for (const w of [limits.primary, limits.secondary]) {
    if (!w || !Number.isFinite(w.used_percent) || !Number.isFinite(w.resets_at) || !Number.isFinite(w.window_minutes))
      continue;
    const window =
      w.window_minutes === 10080 ? 'weekly' : w.window_minutes === 300 ? 'five_hour' : w.window_minutes * 60 + 's';
    const report = current.find((q) => q.stable && q.provider === 'codex' && q.key === account + ':' + window);
    if (report)
      out.push({
        ...report,
        at,
        reset: w.resets_at * 1000,
        remaining: Math.max(0, 100 - w.used_percent),
        plan: limits.plan_type || '',
        status: 'available',
      });
  }
  return out;
}
export async function refreshQuotas(
  store: UsageStore,
  client: import('@getpaseo/usage-client/internal/daemon-client').DaemonClient,
  api: PaseoApi,
) {
  const now = Date.now();
  if (Number(store.setting('nextQuota')) > now) return;
  let next = now + 900000;
  try {
    const rows: Quota[] = [];
    if (client.getLastServerInfoMessage()?.features?.usageSources) {
      const { reports } = await client.listUsageReports();
      for (const r of reports) {
        const key = r.id.slice(r.sourceId.length + 1);
        const stable =
          r.sourceId === 'codex' &&
          r.id.startsWith(r.sourceId + ':') &&
          !!key &&
          !/^[a-f0-9]{64}$/i.test(key) &&
          key !== 'default';
        const cached = r.report.status !== 'available' ? r.lastSuccessful : undefined;
        const measured = normalize(
          r.id,
          r.sourceId,
          cached?.report || r.report,
          Date.parse(cached?.fetchedAt || r.successfulAt || r.fetchedAt) || now,
          stable,
        );
        if (cached || r.refreshDeferred) for (const v of measured) v.status = 'stale';
        rows.push(...measured);
        next = Math.max(next, Date.parse(r.refreshDeferred?.retryAt || '') || 0);
      }
    } else {
      const data = await api.providers.listUsage();
      for (const [i, r] of data.providers.entries()) {
        rows.push(
          ...normalize(r.providerId + i, r.providerId, r, Date.parse(r.fetchedAt || data.fetchedAt) || now, false),
        );
        next = Math.max(next, Date.parse(r.nextRefreshAt || '') || 0);
      }
    }
    store.saveQuotas(rows, 'ready');
  } catch (e) {
    store.saveQuotas([], /usage is off|disabled|forbidden|permission/i.test(String(e)) ? 'disabled' : 'error');
  }
  store.set('nextQuota', String(next));
}
