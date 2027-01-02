import type { Dimension } from '../../shared/usage.ts';
export const ranges = [
  '最近 1 小时',
  '最近 3 小时',
  '最近 6 小时',
  '最近 12 小时',
  '最近 24 小时',
  '今天',
  '昨天',
  '近 7 天',
  '近 30 天',
  '本周',
  '本月',
  '上月',
  '全部历史',
  '自定义',
];
export const labels: Record<Dimension, string> = {
  project: '项目',
  workspace: '工作区',
  session: '会话',
  model: '模型',
  provider: '来源',
  vendor: '厂商',
};
export const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
export function range(name: string, now = Date.now()) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const days = (n: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + n).getTime();
  const month = (n: number) => new Date(today.getFullYear(), today.getMonth() + n, 1).getTime();
  const hours = name.match(/^最近 (\d+)/);
  const from = hours
    ? now - Number(hours[1]) * 3600000
    : name === '今天'
      ? +today
      : name === '昨天'
        ? days(-1)
        : name === '近 30 天'
          ? days(-29)
          : name === '本周'
            ? days(-((today.getDay() + 6) % 7))
            : name === '本月'
              ? month(0)
              : name === '上月'
                ? month(-1)
                : name === '全部历史'
                  ? 0
                  : days(-6);
  return { from, to: name === '昨天' ? +today : name === '上月' ? month(0) : now + 1 };
}
const pad = (n: number) => String(n).padStart(2, '0');
export function stamp(time: number) {
  const d = new Date(time);
  return (
    d.getFullYear() +
    '-' +
    pad(d.getMonth() + 1) +
    '-' +
    pad(d.getDate()) +
    ' ' +
    pad(d.getHours()) +
    ':' +
    pad(d.getMinutes())
  );
}
export function parseTime(value: string) {
  const t = Date.parse(value.trim().replace(' ', 'T'));
  return Number.isFinite(t) && t >= 0 && stamp(t) === value.trim() ? t : NaN;
}
export type UsageLink = {
  host: string;
  project: string;
  native: string;
  workspaceId?: string;
  agent?: string;
  kind: 'session' | 'workspace' | 'quota';
  key: string;
  label: string;
};
let request: UsageLink | undefined;
let expires = 0;
const listeners = new Set<() => void>();
export function openUsage(r: UsageLink) {
  expires = Date.now() + 15000;
  request = r;
  for (const fn of listeners) fn();
}
export function watchUsage(
  host: string,
  project: string,
  native: string,
  agent: string | undefined,
  go: (r: UsageLink) => void,
) {
  const receive = () => {
    if (
      request &&
      request.host === host &&
      request.project === project &&
      request.native === native &&
      Date.now() < expires && request.agent === agent
    ) {
      const link = request;
      request = undefined;
      go(link);
    }
  };
  listeners.add(receive);
  receive();
  return () => {
    listeners.delete(receive);
  };
}
