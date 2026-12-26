import type { Log } from './catalog.ts';

export type SourceStamp = { file: string; size: number; mtime: number };

// Live events can promote a queued census entry in O(1). Backfill still gets
// a turn during sustained activity. There is only one reader per worker.
export class UsageQueue {
  private live = new Map<string, Log>();
  private backlog = new Map<string, Log>();
  private burst = 0;

  get size() {
    return this.live.size + this.backlog.size;
  }

  prioritize(id: string, log: Log) {
    this.backlog.delete(id);
    this.live.set(id, log);
  }

  discover(found: Map<string, Log>, indexed?: Map<string, SourceStamp>) {
    if (indexed) {
      // A full census supersedes stale paths, including disabled providers.
      for (const queue of [this.live, this.backlog]) {
        for (const id of queue.keys()) if (!found.has(id)) queue.delete(id);
      }
    }
    const changed: [string, Log][] = [];
    for (const [id, log] of found) {
      if (this.live.has(id)) {
        this.live.set(id, log);
        continue;
      }
      const stamp = indexed?.get(id);
      if (stamp && stamp.file === log.file && stamp.size === log.size && stamp.mtime === log.mtime) {
        this.backlog.delete(id);
      } else changed.push([id, log]);
    }
    for (const [id, log] of changed.sort((a, b) => b[1].mtime - a[1].mtime)) this.backlog.set(id, log);
  }

  take(): [string, Log] | undefined {
    const live = this.live.size > 0 && (!this.backlog.size || this.burst < 8);
    const queue = live ? this.live : this.backlog;
    const first = queue.entries().next().value;
    if (!first) return;
    queue.delete(first[0]);
    this.burst = live ? this.burst + 1 : 0;
    return first;
  }
}
