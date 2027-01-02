// Host reports contain login labels and arbitrary provider errors. Reduce them
// before returning anything to React. Never retain a completed response.
type Window = { id?: string; remainingPct?: number | null; usedPct?: number | null;
  durationSeconds?: number; resetsAt?: string | null; remaining?: number | null;
  used?: number | null; limit?: number | null; unit?: string };
type Report = { status: string; windows?: Window[]; balances?: Window[]; retryAt?: string;
  problem?: { kind?: string }; observedAt?: string; providerId?: string; fetchedAt?: string };
type Entry = { sourceId: string; id?: string; report: Report; fetchedAt?: string;
  refresh?: string; refreshDeferred?: { retryAt?: string } };
export type QuotaApi = {
  usage?: { list(options: { agentId?: string }): Promise<{ reports: Entry[] }> };
  providers?: { listUsage(): Promise<{ providers: Report[] }> };
};
type Issue = 'unsupported' | 'disabled' | 'denied' | 'offline' | 'error' | 'empty' | 'manual' | 'deferred' | 'expired';
export type Metric = { name: string; suffix?: string; value: number | null; unit: string; reset: number | null; usedOnly: boolean };
export type Account = { provider: string; number: number; metrics: Metric[]; issue?: Issue; at?: number; retry?: number; manual: boolean };
export type QuotaState = { accounts: Account[]; issue?: Issue };
export type QuotaReader = (host: string, workspace: string, agent?: string) => Promise<QuotaState>;

const sources = new Map(Object.entries({
  codex: 'Codex', claude: 'Claude', 'claude-code': 'Claude Code', opencode: 'OpenCode',
  gemini: 'Gemini', cursor: 'Cursor', copilot: 'Copilot', openai: 'OpenAI',
  anthropic: 'Anthropic', openrouter: 'OpenRouter', pi: 'Pi', kimi: 'Kimi', minimax: 'MiniMax',
}));
const number = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const time = (v?: string | null) => v && Number.isFinite(Date.parse(v)) ? Date.parse(v) : undefined;
function metric(w: Window, balance: boolean, index: number): Metric {
  const duration = w.durationSeconds;
  const name = balance ? 'balance' :
    w.id === 'five_hour' || duration === 18000 ? '5h' :
    w.id === 'weekly' || duration === 604800 ? 'week' :
    w.id === 'daily' || duration === 86400 ? 'day' :
    w.id === 'monthly' ? 'month' :
    number(duration) && duration > 0 && duration % 3600 === 0 ? duration / 3600 + 'h' : 'window';
  const remaining = balance ? w.remaining : w.remainingPct;
  const used = balance ? w.used : w.usedPct;
  const limit = balance ? w.limit : 100;
  const usedOnly = !number(remaining) && number(used) && !number(limit);
  const value = number(remaining) ? remaining : !number(used) ? null :
    number(limit) ? Math.max(0, limit - used) : used;
  const unit = !balance ? '%' : ['usd', 'credits', 'requests', 'tokens'].includes(w.unit || '') ? w.unit! : 'unknown';
  return { name: name === 'window' ? name + ' ' + (index + 1) : name,
    value, unit, reset: time(w.resetsAt) ?? null, usedOnly };
}
function issueFor(error: unknown): Issue {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (/usage is off|disabled|not enabled/i.test(text)) return 'disabled';
  if (/forbidden|permission|unauthori[sz]ed|denied|401|403/i.test(text)) return 'denied';
  if (/unsupported|update the host|not supported/i.test(text)) return 'unsupported';
  if (/disconnect|transport|socket|network|offline|timed? ?out/i.test(text)) return 'offline';
  return 'error';
}
export function summarizeReports(entries: Entry[]): QuotaState {
  const accounts: Account[] = [];
  const ids = new Set<string>();
  const unknown = new Map<string, number>();
  for (const entry of entries) {
    const { sourceId, report } = entry;
    if (entry.id) {
      const key = JSON.stringify([sourceId, entry.id]);
      if (ids.has(key)) continue;
      ids.add(key);
    }
    if (!unknown.has(sourceId)) unknown.set(sourceId, unknown.size + 1);
    const provider = sources.get(sourceId) ?? '#' + unknown.get(sourceId);
    const retry = time(entry.refreshDeferred?.retryAt || report.retryAt);
    const issue: Issue | undefined = report.status === 'not_fetched' ? 'manual' :
      report.problem?.kind === 'rejected' ? 'denied' : report.problem?.kind === 'expired' ? 'expired' :
      report.problem?.kind === 'no_quota' ? 'empty' : entry.refreshDeferred || retry ? 'deferred' :
      report.status === 'available' ? undefined : 'error';
    const metrics = report.status === 'available' ? [
      ...(report.windows || []).map((w, i) => metric(w, false, i)),
      ...(report.balances || []).map((w, i) => metric(w, true, i)),
    ] : [];
    const priority = (m: Metric) => m.name === '5h' ? 0 : m.name === 'week' ? 1 : 2;
    metrics.sort((a, b) => priority(a) - priority(b));
    const groups = new Map<string, Metric[]>();
    for (const m of metrics) {
      const group = groups.get(m.name) ?? [];
      group.push(m);
      groups.set(m.name, group);
    }
    for (const group of groups.values()) {
      if (group.length > 1) group.forEach((m, i) => { m.suffix = ' · ' + (i + 1) + '/' + group.length; });
    }
    accounts.push({ provider, number: accounts.length + 1, metrics, manual: entry.refresh === 'manual',
      at: time(report.observedAt || entry.fetchedAt), retry, issue: issue || (!metrics.length ? 'empty' : undefined) });
  }
  return accounts.length ? { accounts } : { accounts, issue: 'empty' };
}
export function createQuotaReader(api?: QuotaApi): QuotaReader {
  const pending = new Map<string, Promise<QuotaState>>();
  async function read(agent?: string): Promise<QuotaState> {
    try {
      if (typeof api?.usage?.list === 'function') {
        const { reports } = await api.usage.list(agent ? { agentId: agent } : {});
        return summarizeReports(reports);
      }
      if (!agent && typeof api?.providers?.listUsage === 'function') {
        const { providers } = await api.providers.listUsage();
        return summarizeReports(providers.map(report => ({ sourceId: report.providerId || '', report, fetchedAt: report.fetchedAt })));
      }
      return { accounts: [], issue: 'unsupported' };
    } catch (error) { return { accounts: [], issue: issueFor(error) }; }
  }
  return (host, workspace, agent) => {
    if (!host || (agent !== undefined && (!agent || !workspace))) return Promise.resolve({ accounts: [], issue: 'denied' });
    const key = JSON.stringify([host, agent ? workspace : '', agent]);
    const existing = pending.get(key);
    if (existing) return existing;
    const work = read(agent).finally(() => pending.delete(key));
    pending.set(key, work);
    return work;
  };
}

// A fixed column always represents the same interval across accounts. Never
// slide the weekly number into an absent five-hour window.
export function summaryMetrics(metrics: Metric[], now: number) {
  const available = (m: Metric) => m.value !== null && (m.reset === null || m.reset > now);
  const pick = (name: string) => metrics.find(m => m.name === name && available(m)) ?? metrics.find(m => m.name === name);
  const five = pick('5h'), week = pick('week');
  const other = metrics.find(m => m.name !== '5h' && m.name !== 'week' && available(m));
  return { five, week, other };
}
