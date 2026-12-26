import { activityObjectId } from './activity-head.ts';
import type { Git } from './git.ts';

export type ProductionChange = { path: string; oldMode: string; mode: string; before: string; after: string };
type Entry = { mode: string; oid: string; type: string };
export const maxEvidenceBytes = 128 * 1024;

// ls-tree descends into a directory when both it and a child are selected.
// Keep such pathspecs apart, including file-to-directory replacements.
function* pathBatches(paths: string[]) {
  let batch: string[] = [],
    bytes = 0;
  for (const path of new Set(paths)) {
    const length = Buffer.byteLength(path) + 1;
    if (!path || length > 64 * 1024 || /\0|\ufffd/.test(path)) throw Error('coverage_path_invalid');
    if (
      batch.length >= 100 ||
      bytes + length > 64 * 1024 ||
      batch.some((name) => name.startsWith(path + '/') || path.startsWith(name + '/'))
    ) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(path);
    bytes += length;
  }
  if (batch.length) yield batch;
}

/** Read only the exact paths at a pinned commit. An incomplete listing must
 * never turn a missing response into evidence that a deletion shipped. */
export async function productionTree(git: Git, commit: string, paths: string[]) {
  const entries = new Map<string, Entry>();
  for (const batch of pathBatches(paths)) {
    const raw = await git.run(['ls-tree', '-z', '--full-tree', commit, '--', ...batch], true, {
      maxBytes: 256 * 1024,
      truncate: true,
    });
    if (raw.truncated || (raw.stdout && !raw.stdout.endsWith('\0'))) throw Error('coverage_tree_incomplete');
    const wanted = new Set(batch);
    for (const row of raw.stdout.split('\0').slice(0, -1)) {
      const match = row.match(/^(\d+) (blob|commit|tree) ([a-f0-9]+)\t([\s\S]+)$/);
      if (!match || !activityObjectId.test(match[3]) || !wanted.delete(match[4])) throw Error('coverage_tree_invalid');
      entries.set(match[4], { mode: match[1], type: match[2], oid: match[3] });
    }
  }
  return entries;
}

// Ask about divergent ordinary blobs only. Looking up sizes for unchanged
// paths can request missing objects in a partial clone.
export async function comparisonSizes(git: Git, changes: ProductionChange[], tree: Map<string, Entry>) {
  const ids = new Set<string>();
  for (const change of changes) {
    const entry = tree.get(change.path);
    if (
      !entry ||
      entry.type !== 'blob' ||
      entry.mode !== change.mode ||
      change.mode === '120000' ||
      entry.oid === change.after ||
      /^0+$/.test(change.after)
    )
      continue;
    if (!activityObjectId.test(change.after)) throw Error('coverage_blob_invalid');
    ids.add(entry.oid);
    ids.add(change.after);
  }
  const names = [...ids],
    sizes = new Map<string, number>();
  for (let start = 0; start < names.length; start += 256) {
    const batch = names.slice(start, start + 256);
    const raw = await git.run(['cat-file', '--batch-check'], true, {
      input: batch.join('\n') + '\n',
      maxBytes: 32 * 1024,
    });
    const lines = raw.stdout.trimEnd().split('\n');
    if (raw.truncated || lines.length !== batch.length) throw Error('coverage_sizes_incomplete');
    for (const [index, line] of lines.entries()) {
      const match = line.match(/^([a-f0-9]+) blob (\d+)$/);
      if (!match || match[1] !== batch[index] || !Number.isSafeInteger(Number(match[2])))
        throw Error('coverage_blob_invalid');
      sizes.set(match[1], Number(match[2]));
    }
  }
  return sizes;
}

/** Up to 2,000 commits can exceed the 64 KiB subprocess input budget.
 * One thousand newline-delimited IDs fit even in SHA-256 repositories.
 * The output budget still applies to the entire inspection. */
export async function changedPaths(git: Git, commits: string[]) {
  const paths = new Set<string>();
  let remaining = 512 * 1024;
  for (let start = 0; start < commits.length; start += 1000) {
    if (!remaining) return { paths, complete: false };
    const batch = commits.slice(start, start + 1000);
    if (!batch.every((sha) => activityObjectId.test(sha))) throw Error('coverage_commit_invalid');
    const raw = await git.run(
      ['diff-tree', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z', '--stdin'],
      true,
      { maxBytes: remaining, truncate: true, input: batch.join('\n') + '\n' },
    );
    for (const path of raw.stdout.split('\0').slice(0, -1)) if (path) paths.add(path);
    if (raw.truncated || (raw.stdout && !raw.stdout.endsWith('\0'))) return { paths, complete: false };
    remaining = Math.max(0, remaining - raw.bytes);
  }
  return { paths, complete: true };
}

function rawChanges(text: string, truncated = false): ProductionChange[] {
  const values = text.split('\0'),
    changes: ProductionChange[] = [];
  if (!truncated && (values.at(-1) !== '' || (values.length - 1) % 2)) throw Error('coverage_changes_invalid');
  for (let i = 0; i + 1 < values.length - 1; i += 2) {
    const match = values[i].match(/^:(\d+) (\d+) ([a-f0-9]+) ([a-f0-9]+) [A-Z]\d*$/);
    if (!match) throw Error('coverage_changes_invalid');
    changes.push({ path: values[i + 1], oldMode: match[1], mode: match[2], before: match[3], after: match[4] });
  }
  return changes;
}

// Preserve the own-commit scope when a selected file became a directory.
// A directory pathspec can include other files or repeat a later child batch.
export async function netChanges(git: Git, base: string, head: string, paths: Set<string>) {
  const names = [...paths].slice(0, 2000);
  const changes = new Map<string, ProductionChange>();
  let complete = names.length === paths.size;
  let processed = 0;
  for (const batch of pathBatches(names)) {
    const raw = await git.run(
      ['diff', '--raw', '-z', '--no-abbrev', '--no-renames', base, head, '--', ...batch],
      true,
      { maxBytes: 128 * 1024, truncate: true },
    );
    if (raw.truncated) complete = false;
    for (const change of rawChanges(raw.stdout, raw.truncated)) {
      if (paths.has(change.path)) changes.set(change.path, change);
    }
    processed += batch.length;
    if (changes.size > 160 && processed < names.length) {
      complete = false;
      break;
    }
  }
  return { changes: [...changes.values()], complete };
}

export type BlobComparison = { change: ProductionChange; productionOid: string };
const windowBytes = 512 * 1024;

// Keep only one window of blobs. The header and trailing LF for each of the
// 128 objects fit in 16 KiB even in a SHA-256 repository.
async function readBlobs(git: Git, ids: Set<string>, sizes: Map<string, number>) {
  const { stdout, truncated } = await git.run(['cat-file', '--batch'], true, {
    input: [...ids].join('\n') + '\n',
    maxBytes: windowBytes + 16 * 1024,
    encoding: 'latin1',
  });
  if (truncated) throw Error('coverage_blobs_incomplete');
  const blobs = new Map<string, string>();
  let start = 0;
  for (const id of ids) {
    const size = sizes.get(id)!;
    const header = id + ' blob ' + size + '\n';
    if (!stdout.startsWith(header, start)) throw Error('coverage_blob_invalid');
    start += header.length;
    const end = start + size;
    if (stdout[end] !== '\n') throw Error('coverage_blobs_incomplete');
    // Split on byte lengths before decoding. Binary and non-ASCII content in
    // one file cannot shift the start of the following object.
    blobs.set(id, Buffer.from(stdout.slice(start, end), 'latin1').toString('utf8'));
    start = end + 1;
  }
  if (start !== stdout.length) throw Error('coverage_blob_invalid');
  return blobs;
}

/** Read only files selected for a text proof. A simple equivalence check needs
 * just production content, whereas reversal detection compares both versions. */
export async function* comparisonContent(
  git: Git,
  checks: BlobComparison[],
  sizes: Map<string, number>,
  both: boolean,
) {
  for (let start = 0; start < checks.length; ) {
    const ids = new Set<string>();
    let bytes = 0,
      end = start;
    while (end < checks.length && end - start < 64) {
      const { change, productionOid } = checks[end];
      const needed = both ? [productionOid, change.after] : [productionOid];
      let extra = 0;
      for (const id of needed) {
        const size = sizes.get(id);
        if (!activityObjectId.test(id) || size === undefined || size > maxEvidenceBytes)
          throw Error('coverage_blob_invalid');
        if (!ids.has(id)) extra += size;
      }
      if (bytes + extra > windowBytes) break;
      for (const id of needed) ids.add(id);
      bytes += extra;
      end++;
    }
    const blobs = await readBlobs(git, ids, sizes);
    for (; start < end; start++) {
      const check = checks[start];
      yield {
        ...check,
        production: blobs.get(check.productionOid)!,
        committed: both ? blobs.get(check.change.after)! : undefined,
      };
    }
  }
}
