import { mapBounded } from '../bounded-map.ts';
import { workspaceInstanceKey } from '../../shared/workspace-lineage.ts';
import type { Observation } from './observation.ts';
import { repositoryScope, workspaceFactsReader } from './organizer-facts.ts';
import { retainedFacts } from './retained-commits.ts';
import { checkReadActive } from './read-cancellation.ts';
import { hash, issue, stable, type Json } from './storage.ts';

/** Check only requested Workspace roots on demand, without commit history reads. */
export async function organizerVersions(observation: Observation, params: Json, signal?: AbortSignal) {
  const requested = Array.isArray(params.workspaceIds) ? params.workspaceIds : [];
  const ids = [...new Set<string>(requested.filter((id: unknown) => typeof id === 'string'))].slice(0, 100);
  if (params.factsOnly === true) {
    const branches = params.productionBranches || {};
    if (params.demand === true) {
      const retained = new Map<string, Json>();
      if (Array.isArray(params.retained))
        for (const row of params.retained) {
          if (row?.instance && ids.includes(row.id)) retained.set(row.id, row);
        }
      const live = ids.filter((id) => !retained.has(id));
      const { facts, issues } = live.length
        ? await observation.demand.readSources(live, signal, {
            branches,
            refs: false,
            force: params.forceDemand === true,
          })
        : { facts: {} as Record<string, Json>, issues: [] as Json[] };
      await mapBounded([...retained], 4, async ([id, saved]) => {
        try {
          facts[id] = await retainedFacts(observation, id, saved, branches, signal);
        } catch (error) {
          checkReadActive(signal);
          const failure = { workspaceId: id, ...issue(error) };
          issues.push(failure);
          facts[id] = { ready: false, error: failure };
        }
      });
      return { facts, issues, notesRevision: undefined };
    }
    const issues: Json[] = [],
      facts: Record<string, Json> = {};
    const read = workspaceFactsReader(observation, branches, signal);
    // The metadata worker admits 32 flights. A large roster must leave room
    // for foreground reads, and a failed record affects only its workspace.
    await mapBounded(ids, 4, async (workspaceId) => {
      try {
        facts[workspaceId] = await read(await repositoryScope(observation, workspaceId, signal));
      } catch (error) {
        checkReadActive(signal);
        const failure = { workspaceId, ...issue(error) };
        issues.push(failure);
        facts[workspaceId] = { ready: false, error: failure };
      }
    });
    return { facts, issues, notesRevision: undefined };
  }
  // Version evidence and token inputs come from the same validated snapshot.
  const { sources, issues } = await observation.demand.readSources(ids, signal);
  const versions = observation.scheduler.versions(ids);
  const ready = new Set(
    versions.repositories.filter((r) => r.sourceReady && !r.sourcePending && !r.issue).map((r) => r.path),
  );
  const materialTokens: Record<string, string> = {};
  for (const id of ids) {
    const scope = sources.get(id);
    if (!scope || !scope.paths.length || !scope.paths.every((path) => ready.has(path))) {
      materialTokens[id] = '';
      continue;
    }
    const { workspace: w, paths } = scope;
    materialTokens[id] = hash(
      stable([
        workspaceInstanceKey(w),
        w.taskBrief,
        w.description,
        w.taskKind,
        w.usage,
        w.displayName,
        w.repositories.map((r) => [r.id, r.repoPath, r.worktreePath, r.sourcePath, r.baseSha]),
        paths.map((path) => [path, versions.tokens[path + '#source'], versions.tokens[path + '#refs']]),
      ]),
    );
  }
  return { ...versions, materialTokens, issues };
}
