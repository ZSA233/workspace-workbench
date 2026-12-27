import { constants } from 'node:fs';
import { join, resolve } from 'node:path';
import { lstat, open, realpath } from '../io/fs-promises.ts';
import { mapBounded } from '../bounded-map.ts';
import { workspaceInstanceKey } from '../../shared/workspace-lineage.ts';
import {
  recentTests, testReview, type TestObservation, type TestRun, type TestReview,
  type TestSource, type TestVersion, type TestVersionMatch,
} from '../../shared/test-observation.ts';
import { Git } from './git.ts';
import { checkReadActive } from './read-cancellation.ts';
import { WorkbenchError, type Json } from './storage.ts';

const MAX_REPOSITORIES = 32;
const MAX_SOURCES = 4;
const MAX_REPORT = 512 * 1024;

type Checkout = { repoPath: string; worktreePath: string; baseSha?: string | null };
type Projection = {
  provider: string; runs: TestRun[]; review: TestReview | null; invalid: TestSource['invalid'];
};

/** Only bundled readers can participate. A project cannot register executable code. */
export interface TestObservationAdapter {
  read(checkout: Checkout, compact: boolean, discover?: boolean): Promise<Projection | null>;
}

async function readFile(root: string, name: 'recent.json' | 'review.json') {
  const file = join(root, name);
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_REPORT) throw Error('invalid_report');
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino ||
        opened.size !== stat.size || opened.nlink !== 1 || await realpath(file) !== file) throw Error('changed_report');
    const bytes = Buffer.alloc(opened.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== opened.size) throw Error('partial_report');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead)));
  } finally { await handle.close(); }
}

const absent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

export const localTestFiles: TestObservationAdapter = {
  async read(checkout, compact, discover) {
    // Select a single report family per repository. Never pair a review
    // from one location with activity from another location.
    return await readProjection(checkout, 'output', compact, discover)
      ?? await readProjection(checkout, '.local', compact, discover);
  },
};

async function readProjection(checkout: Checkout, directory: 'output' | '.local', compact: boolean, discover?: boolean) {
  let path = checkout.worktreePath;
  for (const segment of [directory, 'workbench', 'tests']) {
    path = join(path, segment);
    try {
      const meta = await lstat(path);
      if (!meta.isDirectory()) return null;
    } catch (error) {
      if (absent(error)) return null;
      throw error;
    }
  }
  if (await realpath(path) !== path) throw Error('linked_directory');
  const invalid: TestSource['invalid'] = [];
  let recent, review = null;
  try { recent = recentTests.parse(await readFile(path, 'recent.json')); }
  catch (error) { if (!absent(error)) invalid.push('recent'); }
  if (!compact || (discover && !recent)) {
    try {
      const candidate = testReview.parse(await readFile(path, 'review.json'));
      if (recent && candidate.provider !== recent.provider) throw Error('provider_mismatch');
      review = candidate;
    } catch (error) { if (!absent(error)) invalid.push('review'); }
  }
  if (!recent && !review && !invalid.length) {
    // Don't read the review body in the compact path. Presence alone keeps
    // a review-only primary directory from picking up an unrelated history.
    if (!compact || discover || directory !== 'output') return null;
    try { await lstat(join(path, 'review.json')); }
    catch (error) { if (absent(error)) return null; throw error; }
  }
  const runs = (recent?.runs ?? []).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  return { provider: recent?.provider ?? review?.provider ?? checkout.repoPath, invalid, review,
    runs: compact ? runs.slice(0, 1) : runs };
}

type Fact = { head: string; dirty: boolean };
async function currentVersion(repo: Checkout, deadline: number, signal?: AbortSignal): Promise<Fact | null> {
  try {
    const root = repo.worktreePath;
    if (await realpath(root) !== root || (await lstat(join(root, '.git'))).isSymbolicLink()) return null;
    const git = new Git(root, 1800, deadline, signal, true);
    const { stdout } = await git.run(['status', '--porcelain=v2', '--branch', '--no-ahead-behind',
      '--untracked-files=normal'], true, { maxBytes: 128 * 1024 });
    const head = stdout.match(/^# branch\.oid ([a-f0-9]+)$/m)?.[1];
    return head ? { head, dirty: stdout.split('\n').some(line => line && !line.startsWith('# ')) } : null;
  } catch {
    checkReadActive(signal);
    return null;
  }
}

export async function observeWorkspaceTests(
  workspace: Json, params: Json, signal?: AbortSignal, adapter: TestObservationAdapter = localTestFiles,
): Promise<TestObservation> {
  const instanceKey = workspaceInstanceKey(workspace as { id: string });
  if (workspace.state !== 'active' || workspace.id !== params.workspaceId || params.instanceKey !== instanceKey) {
    throw new WorkbenchError('workspace_identity_changed', 'Workspace is unavailable or was replaced');
  }
  const discover = params.discover === true;
  const compact = discover || params.compact === true;
  const all: Checkout[] = workspace.repositories;
  const repositories = all.slice(0, MAX_REPOSITORIES).filter(repo =>
    typeof repo.worktreePath === 'string' && resolve(repo.worktreePath) === repo.worktreePath);
  checkReadActive(signal);
  const found = await mapBounded(repositories, 3, async repo => {
    checkReadActive(signal);
    try {
      const projection = await adapter.read(repo, compact, discover);
      if (projection) return { repo, projection };
    } catch {
      return { repo, projection: { provider: repo.repoPath, invalid: ['recent'] as TestSource['invalid'], runs: [], review: null } };
    }
  });
  const present = found.filter(row => !!row);
  if (discover) {
    // Discovery returns no report content and never probes Git. Both a
    // stand-alone review and a valid, initially empty feed count as opt-in.
    checkReadActive(signal);
    return { workspaceId: workspace.id, instanceKey, sources: [], truncated: all.length !== repositories.length,
      discovered: present.some(({ projection }) => !!projection.review || !projection.invalid.length) };
  }
  const included = present.slice(0, MAX_SOURCES);
  const facts = new Map<string, Fact | null>();
  if (!compact && included.length) {
    const wanted = new Set<string>();
    for (const { projection } of included) {
      for (const row of [...projection.runs, projection.review]) {
        for (const item of row?.version.repositories ?? []) wanted.add(item.path);
      }
    }
    const deadline = Date.now() + 3200;
    await mapBounded(repositories.filter(r => wanted.has(r.repoPath)), 3, async repo => {
      facts.set(repo.repoPath, await currentVersion(repo, deadline, signal));
    });
  }
  checkReadActive(signal);
  const match = (version: TestVersion, source: Checkout): TestVersionMatch => {
    if (compact || !version.repositories.some(item => item.path === source.repoPath)) return 'unknown';
    let uncertain = version.incomplete, dirty = false;
    for (const item of version.repositories) {
      const current = facts.get(item.path);
      if (!current) uncertain = true;
      else if (item.head !== current.head) return 'changed';
      else if (item.dirty || current.dirty) dirty = true;
    }
    return uncertain ? 'unknown' : dirty ? 'dirty' : 'current';
  };
  const sources = included.map(({ repo, projection }) => {
    const { provider, runs, review, invalid } = projection;
    return {
      repository: repo.repoPath, provider, invalid,
      runs: runs.map(run => ({ ...run, match: match(run.version, repo) })),
      review: review && {
        ...review, match: match(review.version, repo),
        newer: runs.some(run => Date.parse(run.finishedAt ?? run.updatedAt ?? run.startedAt) > Date.parse(review.asOf)),
        differentBase: review.bases.some(item => {
          const base = repositories.find(r => r.repoPath === item.path)?.baseSha;
          return !!base && base !== item.head;
        }),
      },
    };
  });
  return { workspaceId: workspace.id, instanceKey, sources,
    truncated: all.length !== repositories.length || present.length > included.length };
}
