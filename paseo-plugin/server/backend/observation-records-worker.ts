import { IoStore } from '../io/store.ts';
import { withIo } from '../io/context.ts';
let ioStore: IoStore | undefined;
import { parentPort } from 'node:worker_threads';
import { Workspaces } from './workspaces.ts';
import { canonical, issue, stable, withCanonicalSnapshot, type Json, WorkbenchError } from './storage.ts';
let workspaces: Workspaces | undefined;
let configuration = '';
parentPort!.on('message', async ({ id, operation, input, config, event, io }) => {
  if (event === 'drain-io') {
    // Normal traffic uses IoStore's bounded five-second buffer. Acknowledge
    // the final transaction before the parent terminates this worker.
    ioStore?.close();
    parentPort!.postMessage({ event: 'io-drained' });
    return;
  }
  if (io?.recordingPath && !ioStore) ioStore = new IoStore(io.recordingPath);
  return withIo(io ? ioStore : undefined, io || {}, async () => {
    try {
      if (event === 'invalidate') {
        workspaces?.invalidateOrphanScan();
        return;
      }
      const next = stable(config);
      if (!workspaces || configuration !== next) {
        workspaces = new Workspaces(config);
        configuration = next;
        workspaces.onOrphanScanChanged = workspaces.onDiscoveryChanged = () =>
          parentPort!.postMessage({ event: 'roster-changed' });
      }
      const value = await withCanonicalSnapshot(async () => {
        if (operation === 'supplements') {
          if (input.snapshotOnly) return workspaces!.observationSupplementSnapshot();
          const orphanScan = await workspaces!.orphanSnapshot(input.force === true, 250);
          const discovered = await workspaces!.discoverySnapshot(false, 0);
          return { orphanScan, discovered };
        }
        if (operation === 'titleAssociations') return { workspaces: await workspaces!.titleAssociations(input) };
        if (operation === 'roster') return { workspaces: await workspaces!.roster() };
        if (operation === 'list') return workspaces!.list();
        if (operation === 'identify') return workspaces!.identify(input.directory);
        const workspace = workspaces!.get(input.workspaceId);
        if (operation === 'get') return workspace;
        if (operation === 'contexts') {
          // Validate the record and resolve its own repository list in the same
          // snapshot. Never combine a path from a newer workspace with an old base.
          const ids = new Set<string>();
          const paths = workspace.repositories.map((repo: Json) => {
            if (typeof repo.id === 'string' && repo.id.trim()) {
              // WorkspaceRecords.repository prioritizes exact IDs over aliases.
              if (ids.has(repo.id)) throw new WorkbenchError('repository_ambiguous', 'Duplicate repository identity');
              ids.add(repo.id);
            } else if (workspaces!.repository(workspace, repo.repoPath) !== repo) {
              throw new WorkbenchError('repository_ambiguous', 'Repository identity changed');
            }
            return canonical(repo.worktreePath || repo.sourcePath);
          });
          return { workspace, paths };
        }
        if (operation !== 'context') throw Error('Unknown observation metadata operation');
        const repo = workspaces!.repository(workspace, input.repository);
        return { workspace, repo, path: canonical(repo.worktreePath || repo.sourcePath) };
      });
      parentPort!.postMessage({
        id,
        value,
        ...(operation === 'roster' ? { recordReads: workspaces!.recordReadHealth() } : {}),
      });
    } catch (error) {
      parentPort!.postMessage({ id, error: issue(error) });
    }
  });
});
