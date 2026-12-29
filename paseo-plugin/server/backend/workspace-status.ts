import {
  WORKSPACE_STATUS_BATCH,
  type WorkspaceStatusResult,
  type WorkspaceStatusTarget,
} from '../../shared/workspace-status.ts';
import { mapBounded } from '../bounded-map.ts';
import { Git, withBackgroundGit } from './git.ts';
import type { Observation } from './observation.ts';
import { repositoryScope } from './organizer-facts.ts';
import { checkReadActive } from './read-cancellation.ts';
import { WorkbenchError, type Json } from './storage.ts';

type Checkout = { dirty: boolean; unpushed: boolean | null };

/** Porcelain v2 with -z always puts branch headers ahead of path records.
 * Only the first path marker matters. Never parse a filename as a header. */
export function checkoutStatus(output: string, truncated = false): Checkout | null {
  let head = false,
    dirty = false,
    unpushed: boolean | null = null;
  for (const record of output.split('\0')) {
    if (!record) continue;
    if (record.startsWith('# branch.head ')) head = true;
    else if (record.startsWith('# branch.ab ')) {
      const match = /^# branch\.ab \+(\d+) -\d+$/.exec(record);
      if (match) unpushed = Number(match[1]) > 0;
    } else if (!record.startsWith('# ')) {
      if (!/^[12u?] /.test(record)) return null;
      dirty = true;
      break;
    }
  }
  if (!head || (truncated && !dirty)) return null;
  return { dirty, unpushed };
}

function valid(value: unknown): value is WorkspaceStatusTarget {
  if (!value || typeof value !== 'object') return false;
  const { workspaceId, activityScope } = value as WorkspaceStatusTarget;
  return (
    typeof workspaceId === 'string' &&
    workspaceId.length > 0 &&
    workspaceId.length <= 256 &&
    typeof activityScope === 'string' &&
    activityScope.length > 0 &&
    activityScope.length <= 128
  );
}

async function readStatus(git: Git, gitlinkRoot: boolean): Promise<Checkout | null> {
  if ((await git.root()) !== git.path) return null;
  const output = await git.run(
    [
      'status',
      '--porcelain=v2',
      '--branch',
      '--ahead-behind',
      '-z',
      '--no-renames',
      '--untracked-files=normal',
      ...(gitlinkRoot ? ['--ignore-submodules=dirty'] : []),
    ],
    true,
    { maxBytes: 65536, truncate: true },
  );
  return checkoutStatus(output.stdout, output.truncated);
}

/** The caller supplies identities only. Resolve paths from the active record
 * and bind responses to the exact roster scope, including its repository set. */
export async function checkWorkspaceStatus(o: Observation, params: Json, signal?: AbortSignal) {
  const targets: unknown = params.targets;
  if (
    !Array.isArray(targets) ||
    !targets.length ||
    targets.length > WORKSPACE_STATUS_BATCH ||
    !targets.every(valid) ||
    new Set(targets.map((t) => t.workspaceId)).size !== targets.length
  )
    throw new WorkbenchError('workspace_status_targets_invalid', 'Invalid workspace status targets');

  const deadline = Date.now() + 4500;
  const items = await withBackgroundGit(() =>
    mapBounded(targets, 2, async (target): Promise<WorkspaceStatusResult> => {
      checkReadActive(signal);
      const { workspaceId, activityScope } = target;
      const unknown: WorkspaceStatusResult = {
        workspaceId,
        activityScope,
        dirty: null,
        unpushed: null,
        upstreamUnavailable: false,
        incomplete: true,
      };
      try {
        const generation = o.cache.epoch,
          epoch = o.cache.workspaceEpoch(workspaceId);
        const { workspace, paths } = await repositoryScope(o, workspaceId, signal);
        if (!paths.length || workspace.state !== 'active' || o.activity.summary(workspace).activityScope !== activityScope)
          return unknown;
        let failed = false,
          dirty = false,
          ahead = false,
          unavailable = false;
        for (const [index, path] of paths.entries()) {
          checkReadActive(signal);
          if (Date.now() >= deadline) {
            failed = true;
            break;
          }
          const git = new Git(path, o.workspaces.config.gitTimeout, deadline, signal, true);
          const status = await readStatus(git, workspace.repositories[index].role === 'gitlink-root').catch(() => null);
          checkReadActive(signal);
          if (!status) {
            failed = true;
            continue;
          }
          dirty ||= status.dirty;
          ahead ||= status.unpushed === true;
          unavailable ||= status.unpushed === null;
          if (dirty && ahead) break;
        }
        if (
          o.cache.epoch !== generation ||
          o.cache.workspaceEpoch(workspaceId) !== epoch ||
          o.activity.summary(workspace).activityScope !== activityScope
        )
          return unknown;
        // One positive answers the filter. Negative answers require every
        // repository, including ones that timed out, to be accounted for.
        return {
          workspaceId,
          activityScope,
          dirty: dirty || (failed ? null : false),
          unpushed: ahead || (failed || unavailable ? null : false),
          upstreamUnavailable: !failed && !ahead && unavailable,
          incomplete: failed && !(dirty && ahead),
        };
      } catch {
        checkReadActive(signal);
        return unknown;
      }
    }),
  );
  return { items };
}
