import { ioReuse } from "../io/context.ts";
import { join, resolve } from "node:path";
import { workspaceInstanceKey } from '../../shared/workspace-lineage.ts';
import { type Config } from "./config.ts";
import { issue, optionalJson, stable, WorkbenchError, type Json } from "./storage.ts";
import { DerivedJsonWriter } from './derived-json.ts';
import {awaitSharedRead,checkReadActive} from './read-cancellation.ts';

/** Transport budget and refresh intent cannot change the identity of content. */
export function observationCacheIdentity(params: Json): string {
  const { observationBudgetMs: _budget, force: _force, ...content } = params;
  return stable(content);
}

type Entry = {
  ephemeral?: boolean;
  value: Json;
  fingerprint: string;
  time: number;
  bytes: number;
  fingerprintProbed?: boolean;
  owners?: string[];
  instances?: Record<string, string>;
  repoPath?: string;
  ownershipBytes?: number;
};
type Fingerprint = string | (() => Promise<string> | string);
export type CachePublication = { workspaceId?: string; repoPath?: string };
const evictOnRefreshFailure = new Set([
  "file_not_changed",
  "path_invalid",
  "worktree_missing",
  "commit_missing",
  "base_missing",
]);
/** Bounded derived observations; legacy SQLite is retained, never migrated destructively. */
export class ObservationCache {
  private entries = new Map<string, Entry>();
  private retainedBytes = 0;
  private flights = new Map<string, Promise<Json>>();
  private probes = new Set<Entry>();
  private background = new Set<Promise<unknown>>();
  private failures = new Map<string, string>();
  private generation = 0;
  private workspaceGenerations = new Map<string, number>();
  private workspaceInstances = new Map<string, string>();
  private writer: DerivedJsonWriter;
  private rosterSignature = '';
  workspaceEpoch(id: string) { return this.workspaceGenerations.get(id) || 0; }
  invalidateWorkspace(id: string) { if (this.workspaceGenerations.size >= 1000 && !this.workspaceGenerations.has(id)) { this.generation++; this.workspaceGenerations.clear(); } this.workspaceGenerations.set(id, this.workspaceEpoch(id) + 1); }
  private closed = false;
  onProduced?: (scope?: CachePublication) => void;
  config: Config;
  path: string;
  private clock:()=>number;
  constructor(config: Config, clock:()=>number = Date.now) {
    this.clock=clock;
    this.config = config;
    this.path = join(config.stateRoot, "observer-node-cache.json");
    this.writer = new DerivedJsonWriter(this.path);
    try {
      const saved = optionalJson(this.path);
      if (saved.version === 1) {
        for (const [key, entry] of saved.entries || []) {
          if (typeof key !== 'string' || !Number.isSafeInteger(entry?.bytes) || entry.bytes < 0) continue;
          this.install(key, entry);
        }
      }
    } catch {
      this.entries.clear();
      this.retainedBytes = 0;
    }
  }
  // All size changes go through install, remove or a measured ownership delta.
  // Recency changes alone never require scanning the rest of the cache.
  private install(key: string, entry: Entry) {
    this.remove(key);
    // An uncacheable result must not evict every unrelated warm entry.
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || entry.bytes > this.config.cacheBytes) {
      this.failures.delete(key);
      return;
    }
    this.entries.set(key, entry);
    this.retainedBytes += entry.bytes;
    this.trim();
  }
  private remove(key: string) {
    const entry = this.entries.get(key);
    if (entry) {
      this.retainedBytes -= entry.bytes;
      this.entries.delete(key);
    }
  }
  private touch(key: string, entry: Entry) {
    if (this.entries.delete(key)) this.entries.set(key, entry);
  }
  private measureOwners(entry: Entry) {
    const bytes = Buffer.byteLength(JSON.stringify({
      owners: entry.owners, instances: entry.instances, repoPath: entry.repoPath,
    }));
    const delta = bytes - (entry.ownershipBytes || 0);
    entry.bytes += delta;
    entry.ownershipBytes = bytes;
    return delta;
  }
  private own(entry: Entry, scope?: CachePublication) {
    let changed = false;
    const id = scope?.workspaceId;
    if (id) {
      if (!entry.owners?.includes(id)) {
        entry.owners = [...(entry.owners || []), id];
        changed = true;
      }
      const instance = this.workspaceInstances.get(id);
      if (instance && entry.instances?.[id] !== instance) {
        entry.instances = { ...entry.instances, [id]: instance };
        changed = true;
      }
    }
    if (scope?.repoPath && scope.repoPath !== entry.repoPath) {
      const path = resolve(scope.repoPath);
      if (path !== entry.repoPath) { entry.repoPath = path; changed = true; }
    }
    if (!changed && (entry.ownershipBytes !== undefined || !(entry.owners || entry.instances || entry.repoPath))) return 0;
    return this.measureOwners(entry);
  }
  evictWorkspace(id: string) {
    this.invalidateWorkspace(id); this.generation++;
    for (const [key, entry] of this.entries) {
      const owners = entry.owners || [entry.value.workspaceId || entry.value.workspace?.id].filter(Boolean);
      if (owners.includes(id)) {
        entry.owners = owners.filter(owner => owner !== id);
        if (entry.instances) delete entry.instances[id];
        if (!entry.owners.length) { this.remove(key); this.failures.delete(key); }
        else this.retainedBytes += this.measureOwners(entry);
      } else if (Array.isArray(entry.value.workspaces)) { this.remove(key); this.failures.delete(key); }
    }
    this.writer.save({ version: 1, entries: [...this.entries].filter(([,entry])=>!entry.ephemeral) });
  }
  /** Only call with a complete, successfully decoded record roster. */
  reconcileWorkspaces(workspaces: Json[]) {
    if (workspaces.some(w => !w.id || w.state === 'record_invalid')) return;
    const active = workspaces.filter(w => w.state !== 'removed');
    const instances = new Map(active.map(w => [String(w.id), workspaceInstanceKey(w as Json & { id: string })]));
    const signature = stable(active.map(w => ({ id: w.id, instance: instances.get(w.id), root: w.treePath || w.sourceRoot, repositories: (w.repositories || []).map((r: Json) => resolve(r.worktreePath || r.sourcePath)).sort() })).sort((a,b)=>a.id.localeCompare(b.id)));
    if (signature === this.rosterSignature) return;
    this.rosterSignature = signature;
    const repositories = new Map<string, string[]>();
    for (const w of active) for (const repo of w.repositories || []) { const path = resolve(repo.worktreePath || repo.sourcePath); repositories.set(path, [...(repositories.get(path) || []), w.id]); }
    this.generation++; // Late producers from the retired roster cannot restore discarded entries.
    for (const [key, entry] of this.entries) {
      const value = entry.value, id = value.workspaceId || value.workspace?.id;
      const repo = entry.repoPath || value.repoPath || value.repository?.repoPath;
      const owners = id ? entry.owners || [id] : repo ? repositories.get(resolve(repo)) : entry.owners;
      if (owners) {
        entry.owners = owners.filter(owner => instances.has(owner) && (!entry.instances?.[owner] || entry.instances[owner] === instances.get(owner)));
        if (entry.owners.length) {
          if (entry.instances) {
            for (const owner of Object.keys(entry.instances)) if (!entry.owners.includes(owner)) delete entry.instances[owner];
          }
          this.retainedBytes += this.measureOwners(entry);
          continue;
        }
      }
      // Old unowned JSON snapshots are derived data, safe to recompute after migration.
      this.remove(key); this.failures.delete(key);
    }
    this.trim();
    this.workspaceInstances = instances;
    this.writer.save({ version: 1, entries: [...this.entries].filter(([,entry])=>!entry.ephemeral) });
  }
  private trim() {
    while (this.entries.size && (this.entries.size > this.config.cacheEntries || this.retainedBytes > this.config.cacheBytes)) {
      const key = this.entries.keys().next().value!;
      this.remove(key);
      this.failures.delete(key);
    }
  }
  private metadata(entry: Entry, refreshing = false, failureCode?: string): Json {
    const sourceObservation = entry.value.observation || {};
    const observation = { ...sourceObservation };
    if (failureCode && !['partial', 'unavailable'].includes(failureCode)) {
      observation.state = 'partial';
      observation.issues = [...(observation.issues || []), { code: failureCode }];
    }
    const observationState = observation.state || "ready";
    const ageMs = Math.max(0, this.clock() - entry.time);
    const observedAt = observation.observedAt;
    const cacheState = refreshing
      ? "refreshing"
      : observationState !== "ready"
        ? "degraded"
        : "fresh";
    observation.cacheState = cacheState;
    observation.cacheAgeMs = ageMs;
    observation.refreshing = refreshing;
    if (!observation.lastObservedAt && observedAt)
      observation.lastObservedAt = observedAt;
    if (!observation.lastSuccessfulAt && observationState === "ready")
      observation.lastSuccessfulAt = observedAt;
    ioReuse('file','observation snapshot','reused');
    return {
      ...entry.value,
      cache: {
        state: refreshing ? "refreshing" : "fresh",
        refreshing,
        updatedAt: new Date(entry.time).toISOString(),
        ageMs,
      },
      observation,
    };
  }
  private produce(key: string, fingerprint: Fingerprint, work: () => Promise<Json>, scope?: CachePublication) {
    if (this.closed) throw new WorkbenchError("observer_closed", "observation cache is closed");
    const active = this.flights.get(key);
    if (active) {ioReuse('file','observation snapshot','joined');return active;}
    if (this.flights.size >= 32) throw new WorkbenchError("observer_busy", "snapshot computation limit reached");
    const generation = this.generation;
    const workspaceGeneration = scope?.workspaceId ? this.workspaceEpoch(scope.workspaceId) : 0;
    const isCurrent = () => generation === this.generation &&
      (!scope?.workspaceId || workspaceGeneration === this.workspaceEpoch(scope.workspaceId));
    const flight = work()
      .then((value) => {
        const previous = this.entries.get(key);
        if (value.observation?.state === "partial" && previous)
          for (const [field, id] of [
            ["repositories", "repoPath"],
            ["workspaces", "id"],
          ])
            if (Array.isArray(value[field]))
              value[field] = value[field].map((row: Json) => {
                const transient = [
                  ...(row.issues || []),
                  ...(row.changeIssues || []),
                ].some((e: Json) =>
                  [
                    "git_timeout",
                    "observation_timeout",
                    "observer_busy",
                    "observer_timeout",
                    "observer_unavailable",
                    "observer_connection_refused",
                    "observer_socket_error",
                  ].includes(e.code),
                );
                const old = previous.value[field]?.find(
                  (r: Json) => r[id] === row[id],
                );
                return transient && old
                  ? { ...old, observationStale: true, issues: row.issues }
                  : row;
              });
        if (value.observation) {
          value.observation.lastObservedAt = value.observation.observedAt;
          if (value.observation.state === "ready")
            value.observation.lastSuccessfulAt = value.observation.observedAt;
          else if (previous?.value.observation?.lastSuccessfulAt)
            value.observation.lastSuccessfulAt =
              previous.value.observation.lastSuccessfulAt;
          else delete value.observation.lastSuccessfulAt;
        }
        const entry = {
          value, owners: previous?.owners, instances: previous?.instances, repoPath: previous?.repoPath,
          // A function fingerprint is deliberately evaluated after the
          // observation is produced.  A slow fingerprint must never delay an
          // existing cached snapshot (or the first useful response).
          fingerprint: typeof fingerprint === "string" ? fingerprint : "pending",
          time: this.clock(),
          bytes: Buffer.byteLength(JSON.stringify(value)),
        };
        this.own(entry, scope);
        if (isCurrent()) {
          this.install(key, entry);
          this.onProduced?.(scope);
          if (this.entries.has(key) && value.observation?.state && value.observation.state !== "ready")
            this.failures.set(key, value.observation.state);
          else this.failures.delete(key);
        }
        if (typeof fingerprint !== "string" && this.background.size >= 32) entry.fingerprint = "unavailable";
        if (typeof fingerprint !== "string" && this.background.size < 32 && this.entries.get(key) === entry) {
          const pending = Promise.resolve()
            .then(() => fingerprint())
            .then((nextFingerprint) => {
              const current = this.entries.get(key);
              if (generation === this.generation && current === entry) {
                current.fingerprint = nextFingerprint;
                current.fingerprintProbed = true;
              }
            })
            .catch(() => {
              const current = this.entries.get(key);
              if (generation === this.generation && current === entry)
                current.fingerprint = "unavailable";
            });
          this.background.add(pending);
          void pending.finally(() => this.background.delete(pending));
        }
        return this.metadata(entry);
      })
      .catch((error) => {
        // A failure from an invalidated workspace must not evict a newer
        // successful entry with the same key or leak a stale warning into it.
        if (!isCurrent()) throw error;
        const code = issue(error).code;
        // A background refresh is stale-while-revalidate: transient failures
        // must leave the last good entry available for the next request. Only
        // errors that make this cache key permanently invalid evict it.
        if (evictOnRefreshFailure.has(code)) this.remove(key);
        this.failures.set(key, code);
        if (this.failures.size > 256)
          this.failures.delete(this.failures.keys().next().value!);
        throw error;
      })
      .finally(() => {
        if (this.flights.get(key) === flight) this.flights.delete(key);
      });
    this.flights.set(key, flight);
    return flight;
  }
  private startFingerprintProbe(
    key: string,
    entry: Entry,
    fingerprint: () => Promise<string> | string,
    work: () => Promise<Json>,
    scope?: CachePublication,
  ): void {
    // A function fingerprint is intentionally rechecked on later reads. The
    // first probe makes a persisted entry usable across process generations;
    // subsequent probes let scheduler revisions invalidate an already visible
    // snapshot without making the request wait for Git. `probes` still keeps
    // concurrent reads to one probe per entry.
    if (this.probes.has(entry) || entry.fingerprint === "pending" || this.background.size >= 32) return;
    this.probes.add(entry);
    entry.fingerprintProbed = true;
    const probe = Promise.resolve()
      .then(() => fingerprint())
      .then(async (nextFingerprint) => {
        const current = this.entries.get(key);
        if (
          current === entry &&
          nextFingerprint !== "unavailable" &&
          nextFingerprint !== entry.fingerprint
        )
          await this.produce(key, nextFingerprint, work, scope).catch(() => {});
      })
      .catch(() => {})
      .finally(() => this.probes.delete(entry));
    this.background.add(probe);
    void probe.finally(() => this.background.delete(probe));
  }
  get epoch() { return this.generation; }
  retained(key: string): Json | undefined {
    const entry = this.entries.get(key);
    return entry ? this.metadata(entry, this.flights.has(key), this.failures.get(key)) : undefined;
  }
  publish(key: string, fingerprint: string, value: Json, scope?: CachePublication, expectedEpoch = this.generation): void {
    if (this.closed || expectedEpoch !== this.generation) return;
    this.failures.delete(key);
    const entry = { value, fingerprint, time: this.clock(), bytes: Buffer.byteLength(JSON.stringify(value)) }; this.own(entry, scope);
    this.install(key, entry); this.onProduced?.(scope);
  }
  /** Transient name indices share this cache's entry/byte quota and ownership fences. */
  publishTransient(key:string,fingerprint:string,value:Json,scope:CachePublication,bytes:number){
    if(this.closed)return;
    const entry:Entry={value,fingerprint,time:this.clock(),bytes,ephemeral:true};this.own(entry,scope);
    this.install(key, entry);
  }
  transient(key:string,fingerprint:string):Json|undefined{
    const entry=this.entries.get(key);if(!entry?.ephemeral||entry.fingerprint!==fingerprint)return;
    this.touch(key, entry);return entry.value;
  }
  peek(key: string, fingerprint: string): Json | undefined {
    const entry = this.entries.get(key);
    if (!entry || entry.fingerprint !== fingerprint || this.failures.has(key) || entry.value.observation?.state !== 'ready') return undefined;
    this.touch(key, entry);
    return this.metadata(entry);
  }
  async read(key: string, fingerprint: Fingerprint, work: () => Promise<Json>, versioned = false, waitFresh = false, scope?: CachePublication, signal?:AbortSignal): Promise<Json> {
    checkReadActive(signal);
    if (this.closed) throw new WorkbenchError("observer_closed", "observation cache is closed");
    const entry = this.entries.get(key);
    if (entry) {
      const delta = this.own(entry, scope);
      if (delta) {
        this.retainedBytes += delta;
        if (entry.bytes > this.config.cacheBytes) {
          this.remove(key);
          this.failures.delete(key);
        } else {
          this.touch(key, entry);
          this.trim();
        }
      }
    }
    const fingerprintMatches =
      typeof fingerprint !== "string" || entry?.fingerprint === fingerprint;
    const healthy = !this.failures.has(key) && (!entry?.value.observation?.state || entry.value.observation.state === 'ready');
    // Partial entries retain the TTL cooldown, but cannot become immortal just
    // because the source token is unchanged (including persisted snapshots).
    if (entry && fingerprintMatches && (versioned && healthy || this.clock() - entry.time <= this.config.cacheTtl)) {
      this.touch(key, entry);
      if (typeof fingerprint !== "string")
        this.startFingerprintProbe(key, entry, fingerprint, work, scope);
      return this.metadata(entry, false, this.failures.get(key));
    }
    if (entry && !waitFresh) {
      try { void this.produce(key, fingerprint, work, scope).catch(() => {}); }
      catch (error) {
        const retained = this.metadata(entry);
        return { ...retained, observation: { ...retained.observation, cacheState: "degraded", refreshing: false,
          issues: [{ code: issue(error).code }] } };
      }
      return this.metadata(entry, true, this.failures.get(key));
    }
    // A producer started before a mutation may still carry the old fingerprint.
    // A caller awaiting fresh data must recheck after that producer settles.
    const active = this.flights.get(key);
    if (waitFresh && active) {
      await awaitSharedRead(()=>active.catch(() => {}),signal);
      return this.read(key, fingerprint, work, versioned, waitFresh, scope,signal);
    }
    return awaitSharedRead(()=>this.produce(key, fingerprint, work, scope),signal);
  }
  clear() {
    this.generation++;
    this.entries.clear();
    this.retainedBytes = 0;
    this.failures.clear();
    this.probes.clear();
  }
  status() {
    return {
      memory: {
        entries: this.entries.size,
        bytes: this.retainedBytes,
        maxEntries: this.config.cacheEntries,
        maxBytes: this.config.cacheBytes,
      },
      persistent: { format: "json", path: this.path },
      refreshing: this.flights.size,
      background: this.background.size,
      probes: this.probes.size,
      closed: this.closed,
      failedRefreshes: this.failures.size,
      issueCodes: [...new Set(this.failures.values())],
      ttlSeconds: this.config.cacheTtl / 1000,
    };
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    this.generation++;
    while (this.flights.size || this.background.size)
      await Promise.allSettled([...this.flights.values(), ...this.background]);
    this.writer.save({ version: 1, entries: [...this.entries].filter(([,entry])=>!entry.ephemeral) }); await this.writer.flush();
    this.entries.clear();
    this.retainedBytes = 0;
    this.failures.clear();
    this.probes.clear();
  }
}
