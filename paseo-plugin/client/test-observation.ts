import type { TestRun, TestSource, TestVersionMatch } from '../shared/test-observation.ts';

export function runLabel(row: TestRun, zh: boolean) {
  const state = {
    running: ['尚无结束记录', 'No finish recorded'], passed: ['通过', 'Passed'], failed: ['失败', 'Failed'],
    skipped: ['跳过', 'Skipped'], not_run: ['未运行', 'Not run'], infra_error: ['执行异常', 'Error'],
    incomplete: ['未完成', 'Incomplete'], cancelled: ['已取消', 'Cancelled'], unknown: ['未知', 'Unknown'],
  }[row.status];
  if (row.status === 'passed' && (row.kind === 'command' || !row.counts.passed)) return zh ? '命令成功' : 'Exit 0';
  if (row.status === 'running' && row.counts.failed) return zh ? '已出现失败' : 'Failure observed';
  return state[zh ? 0 : 1];
}

export function countLabel(c: TestRun['counts'], zh: boolean, pending = false) {
  const entries = [
    [c.passed, zh ? '通过' : 'passed'], [c.failed, zh ? '失败' : 'failed'],
    [c.skipped, zh ? '跳过' : 'skipped'], [c.not_run, pending ? (zh ? '待报告' : 'pending') : (zh ? '未运行' : 'not run')],
  ];
  return entries.filter(([n]) => n).map(([n, label]) => n + ' ' + label).join(' · ');
}

export function overviewLabel(row: TestRun, zh: boolean) {
  const detail = row.kind !== 'command' && countLabel(row.counts, zh, !row.finishedAt);
  if (!detail || !row.counts.failed && ['failed', 'infra_error', 'cancelled', 'incomplete', 'unknown'].includes(row.status))
    return runLabel(row, zh);
  return detail;
}

export function matchLabel(match: TestVersionMatch, zh: boolean) {
  return {
    current: ['提交一致', 'Matching commits'], changed: ['提交已变化', 'Commits changed'],
    dirty: ['有未提交改动，版本待核对', 'Uncommitted changes · unverified'],
    unknown: ['版本未核实', 'Unverified version'],
  }[match][zh ? 0 : 1];
}

export function selectedSource(sources: TestSource[], selected?: string) {
  const activity = (source: TestSource) => Date.parse(source.runs[0]?.startedAt || source.review?.asOf || '') || 0;
  return sources.find(s => s.repository === selected) ??
    sources.reduce<TestSource | undefined>((best, s) => !best || activity(s) > activity(best) ? s : best, undefined);
}

export function latestRun(sources: TestSource[]) {
  return sources.flatMap(s => s.runs).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
}

export function timestamp(value: string) {
  const date = new Date(value);
  const two = (n: number) => String(n).padStart(2, '0');
  return date.getFullYear() + '-' + two(date.getMonth() + 1) + '-' + two(date.getDate()) + ' ' +
    two(date.getHours()) + ':' + two(date.getMinutes()) + ':' + two(date.getSeconds());
}

// A capsule can open an existing panel or mount a new one. A short-lived
// request may only select the tab in the same host and workspace instance.
type Target = { host: string; agent?: string; project: string; native: string; instance: string };
let pending: { key: string; until: number } | undefined;
const listeners = new Set<() => void>();
const key = (t: Target) => JSON.stringify([t.host, t.project, t.native, t.instance, t.agent]);

export function openTests(target: Target) {
  pending = { key: key(target), until: Date.now() + 15_000 };
  for (const receive of listeners) receive();
}

export function watchTests(target: Target, go: () => void) {
  const receive = () => {
    if (pending && pending.until >= Date.now() && pending.key === key(target)) {
      pending = undefined;
      go();
    }
  };
  listeners.add(receive);
  receive();
  return () => { listeners.delete(receive); };
}

export type ObservedRun = TestSource['runs'][number];
export type Review = NonNullable<TestSource['review']>;

export function methodText(review: Pick<Review, 'methods'>, field: keyof NonNullable<Review['methods']>, zh: boolean) {
  const note = review.methods?.[field];
  return (zh ? note?.zh || note?.en : note?.en || note?.zh) ?? '';
}

export function testSections(source: TestSource) {
  return {
    metrics: !!source.review?.executions,
    history: source.runs.length > 0,
    changes: source.review?.changes != null,
    selection: source.review?.expectations != null,
  };
}

/** A provider can reuse IDs across snapshots. A changed definition may only
 * point to a finished run in this source and this exact reviewed snapshot. */
export function reviewedRuns(review: Review, rows: ObservedRun[]) {
  const result = new Map<string, ObservedRun>();
  const version = review.version;
  if (version.incomplete) return result;
  const repos = new Map(version.repositories.map(repo => [repo.path, repo]));
  const asOf = Date.parse(review.asOf);
  for (const row of rows) {
    if (row.kind === 'command' || !row.finishedAt || Date.parse(row.finishedAt) > asOf ||
      row.version.id !== version.id || row.version.incomplete || row.version.repositories.length !== repos.size) continue;
    if (row.version.repositories.every(repo => {
      const expected = repos.get(repo.path);
      return expected?.head === repo.head && expected.dirty === repo.dirty;
    })) result.set(row.id, row);
  }
  return result;
}

/** The activity strip includes standalone checks and commands, while the
 * provider decides which runs contribute to its deduplicated review. */
export function runMix(rows: ObservedRun[], zh: boolean) {
  const counts = { tests: 0, checks: 0, command: 0 };
  for (const row of rows) counts[row.kind]++;
  const labels = (['tests', 'checks', 'command'] as const).filter(kind => counts[kind]).map(kind => {
    const n = counts[kind];
    const label = zh ? { tests: '测试', checks: '检查', command: '命令' }[kind]
      : { tests: 'test run', checks: 'check', command: 'command' }[kind] + (n === 1 ? '' : 's');
    return n + ' ' + label;
  });
  return labels.length > 1 ? labels.join(' · ') : '';
}

export function runTone(row: TestRun) {
  if (row.counts.failed || row.status === 'failed' || row.status === 'infra_error') return 'bad';
  if (row.status === 'skipped') return 'skipped';
  if (row.status !== 'passed' || row.counts.not_run) return 'pending';
  return row.kind === 'command' || !row.counts.passed ? 'exit' : 'good';
}

export function runsInScope(rows: ObservedRun[], includeHistory: boolean) {
  const current = rows.filter(row => row.match === 'current');
  const canSwitch = current.length > 0 && current.length < rows.length;
  const runs = canSwitch && !includeHistory ? current : rows;
  const issues = runs.filter(row => ['bad', 'pending'].includes(runTone(row)));
  const failed = issues.filter(row => runTone(row) === 'bad').length;
  const uniformMatch = runs.length && runs.every(r => r.match === runs[0].match) ? runs[0].match : null;
  return { runs, canSwitch, issues, failed, uniformMatch, pending: issues.length - failed,
    matching: runs.length > 0 && runs.length === current.length };
}

export function durationMs(row: TestRun) {
  return row.finishedAt ? Date.parse(row.finishedAt) - Date.parse(row.startedAt) : null;
}

export function durationLabel(ms: number | null) {
  if (ms === null) return '–';
  if (ms > 0 && ms < 100) return '<0.1 s';
  if (ms >= 3_600_000) return (ms / 3_600_000).toFixed(1) + ' h';
  if (ms >= 600_000) return (ms / 60_000).toFixed(1) + ' m';
  return (ms / 1000).toFixed(1) + ' s';
}

export function numberLabel(n: number) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Preserve exact values in the review and details. Only compact constrained cells. */
export function cellNumber(n: number, maxCharacters: number) {
  const whole = numberLabel(n);
  if (whole.length <= maxCharacters) return whole;
  if (String(n).length <= maxCharacters) return String(n);
  const unit = n >= 1e9 ? 1e9 : n >= 1e6 ? 1e6 : 1e3;
  const decimals = Math.min(2, Math.max(0, maxCharacters - String(Math.floor(n / unit)).length - 2));
  const scale = 10 ** decimals;
  const display = Math.floor(n / unit * scale) / scale;
  return display + (unit === 1e9 ? 'B' : unit === 1e6 ? 'M' : 'K');
}

export function targetTitle(row: TestRun) {
  return row.target?.title || runTitle(row.name);
}

export function reviewTarget(source: TestSource) {
  const { review } = source;
  if (!review?.runId || review.executions !== 1) return;
  // An explicitly linked run still has a name if the checkout changed mid-run.
  // Keep the unverified version indication and never use this link for coverage.
  const run = source.runs.find(item => item.id === review.runId);
  if (!run?.target || run.kind === 'command' || run.finishedAt !== review.asOf ||
    run.target.unit && review.unit && run.target.unit !== review.unit) return;
  const version = review.version;
  if (run.version.id !== version.id || run.version.incomplete !== version.incomplete ||
    run.version.repositories.length !== version.repositories.length ||
    run.version.repositories.some(repo => !version.repositories.some(other =>
      repo.path === other.path && repo.head === other.head && repo.dirty === other.dirty))) return;
  const { passed, failed, skipped, not_run } = run.counts;
  if (review.counts.passed === passed && review.counts.failed === failed && review.counts.skipped === skipped &&
    review.counts.not_run === not_run) return run.target;
}

export type ActivityFilter = 'all' | 'failures' | 'pending';

export function filteredActivity(rows: ObservedRun[], filter: ActivityFilter) {
  return filter === 'all' ? rows : rows.filter(row => runTone(row) === (filter === 'failures' ? 'bad' : 'pending'));
}

/** Do not turn a Git comparison into an execution error. A boundary is
 * shown once per chronological group, including after a status filter. */
export function versionGroup(row: ObservedRun, previous: ObservedRun | undefined, zh: boolean) {
  const group = (match: TestVersionMatch) => match === 'dirty' ? 'unknown' : match;
  if (previous && group(row.match) === group(previous.match)) return '';
  return {
    current: ['当前提交', 'Current commit'],
    changed: ['历史提交', 'Older commits'],
    unknown: ['版本未核实', 'Unverified version'],
  }[group(row.match)][zh ? 0 : 1];
}

export function runTitle(name: string) {
  if (name.length <= 28 || !name.includes(' / ')) return name;
  return name.split(' / ').pop()!.trim() || name;
}

// Keep a label from the reported test id, even for providers without paths.
export function failureSamples(rows: ObservedRun[], max = 3) {
  const samples = new Map<string, { name: string; example: string; row: ObservedRun }>();
  for (const row of rows) {
    if (runTone(row) !== 'bad') continue;
    for (const example of row.examples) {
      const fields = example.split(' · ')[0].split('::');
      const path = fields.find(field => field.includes('/') || /\.\w+$/.test(field));
      const identity = path || fields.join('::');
      if (!samples.has(identity)) samples.set(identity, { name: identity.split('/').pop() || example, example, row });
      if (samples.size >= max) return [...samples.values()];
    }
  }
  return [...samples.values()];
}

/** Display a long qualified identifier in two pieces. The delimiter stays in
 * the prefix so the exact project label can always be reconstructed. */
export function evidenceParts(value: string) {
  const end = value.indexOf(' · ');
  const cut = value.lastIndexOf('::', end === -1 ? value.length : end);
  if (value.length < 52 || cut < 1 || cut + 2 >= value.length) return { prefix: '', body: value };
  return { prefix: value.slice(0, cut + 2), body: value.slice(cut + 2) };
}
