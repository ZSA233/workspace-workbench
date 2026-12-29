import type { CacheResource, CacheUsage } from '../shared/cache-management.ts';
export function cacheBytes(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MiB`;
  return `${(value / 1024 ** 3).toFixed(2)} GiB`;
}
export function cacheUsageText(usage: CacheUsage | undefined, zh: boolean) {
  return usage?.bytes === null || !usage ? zh ? '待统计' : 'Pending' : cacheBytes(usage.bytes);
}
export function measurementStatus(usage: CacheUsage, zh: boolean) {
  if (usage.invalidatedAt != null) return zh ? '上次测量，待更新' : 'Previous measurement · outdated';
  return {
    pending: ['待统计', 'Pending'], ready: ['已测量', 'Measured'], partial: ['部分测量', 'Partial'],
    failed: ['测量失败', 'Failed'], missing: ['目录不存在', 'Missing directory'],
  }[usage.state][zh ? 0 : 1];
}
export function cacheRelationship(resources: CacheResource[], zh: boolean) {
  if (!resources.length) return zh ? '缓存待统计' : 'Cache pending';
  if (resources.some(resource => resource.scope === 'project')) return zh ? '项目共享' : 'Project shared';
  if (resources.some(resource => resource.scope === 'global')) return zh ? '全局共享' : 'Globally shared';
  return resources.some(resource => resource.references.length > 1) ? zh ? '共享缓存' : 'Shared cache' : zh ? '独占缓存' : 'Dedicated cache';
}

/** Unknown sizes stay at the end in either direction. Retain the server order on ties. */
export function rankByUsage<T extends { usage: { bytes: number | null } }>(rows: readonly T[], ascending = false) {
  return [...rows].sort((left, right) => {
    const a = left.usage.bytes, b = right.usage.bytes;
    if (a === null) return b === null ? 0 : 1;
    if (b === null) return -1;
    return ascending ? a - b : b - a;
  });
}
