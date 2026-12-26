import { comparisonPatches } from './production-patches.ts';
import { activityObjectId } from './activity-head.ts';
import { posix } from 'node:path';
import type { Git } from './git.ts';
import { requirementReversal } from './production-text.ts';

import {
  type BlobComparison,
  comparisonSizes,
  maxEvidenceBytes,
  productionTree,
  type ProductionChange,
} from './production-tree.ts';
export type { ProductionChange } from './production-tree.ts';
type Publication = {
  basis: 'identical-tree' | 'integrated' | 'source-integrated';
  rollbackPaths: string[];
  review?: boolean;
};
const missing = (oid: string | undefined) => !oid || /^0+$/.test(oid);
const hashedAsset = /^assets\/[\w.-]+-[\w-]{6,}\.(?:js|css)(?:\.map)?$/;

/** A generated bundle is identified by both committed module manifests and
 * existing production objects, never by a commit subject or directory name. */
async function bundles(git: Git, head: string, production: string, paths: string[]) {
  const candidates = new Set<string>();
  for (const path of paths) {
    if (posix.basename(path) === 'index.html') candidates.add(posix.dirname(path));
    const match = path.match(/^(.*)\/assets\/[\w.-]+-[\w-]{6,}\.(?:js|css)(?:\.map)?$/);
    if (match) candidates.add(match[1]);
  }
  const roots: Array<{ prefix: string; replaced: boolean }> = [];
  for (const root of [...candidates].slice(0, 8))
    try {
      const prefix = root === '.' ? '' : root + '/',
        path = prefix + 'index.html';
      const read = async (ref: string) => {
        const entry = await git.run(['ls-tree', '-z', ref, '--', path], true, { maxBytes: 4096 });
        if (!/^100(?:644|755) blob /.test(entry.stdout)) throw Error('bundle_manifest_unavailable');
        return (await git.run(['show', ref + ':' + path], true, { maxBytes: 65536 })).stdout;
      };
      const old = await read(head),
        current = await read(production);
      const assets = (html: string) =>
        [...html.matchAll(/(?:src|href)=["'](?:\.\/|\/)?(assets\/[\w.-]+-[\w-]{6,}\.(?:js|css))["']/g)].map(
          (m) => m[1],
        );
      const before = assets(old),
        after = assets(current);
      if (
        !/type=["']module["']/.test(old) ||
        !/type=["']module["']/.test(current) ||
        !before.some((p) => p.endsWith('.js')) ||
        !after.some((p) => p.endsWith('.js'))
      )
        continue;
      const assetsInProduction = await productionTree(
        git,
        production,
        after.map((asset) => prefix + asset),
      );
      const complete = after.every((asset) =>
        /^100(?:644|755)$/.test(assetsInProduction.get(prefix + asset)?.mode || ''),
      );
      if (complete) roots.push({ prefix, replaced: old !== current });
    } catch {
      if (git.signal?.aborted) throw Error('observer_cancelled');
    }
  return roots;
}

type PublicationInput = {
  base: string;
  head: string;
  production: string;
  paths: string[];
  changes: ProductionChange[];
  complete: boolean;
};
type Generated = (path: string, replaced?: boolean) => boolean;

async function onlyGeneratedChanges(git: Git, head: string, production: string, generated: Generated) {
  const remaining = await git.run(['rev-list', '--max-count=41', head, '--not', production, '--'], true, {
    maxBytes: 8192,
  });
  const commits = remaining.stdout.trim().split('\n').filter(Boolean);
  if (!commits.length || commits.length > 40) return false;
  for (const sha of commits) {
    const changed = await git.run(
      ['diff-tree', '--root', '--no-commit-id', '--name-only', '--no-renames', '-r', '-m', '--first-parent', '-z', sha],
      true,
      { maxBytes: 128 * 1024, truncate: true },
    );
    const names = changed.stdout.split('\0').filter(Boolean);
    if (changed.truncated || !names.length || names.some((path) => !generated(path, true))) return false;
  }
  return true;
}

// A revert can be followed by a reapplication. In that case the current
// content must be checked instead of trusting either log in isolation.
async function needsContentReview(git: Git, { base, head, production }: PublicationInput) {
  const history = await git.run(
    ['log', '--ancestry-path', '--format=%B%x1e', '--max-count=2001', head + '..' + production],
    true,
    { maxBytes: 256 * 1024, truncate: true },
  );
  if (history.truncated || history.stdout.split('\x1e').length > 2001) return true;
  const reverted = new Set([...history.stdout.matchAll(/This reverts commit ([a-f0-9]{40,64})\b/gi)].map((m) => m[1]));
  if (!reverted.size) return false;
  if (reverted.size > 20) return true;
  const own = await git.run(
    ['rev-list', '--first-parent', '--no-merges', '--max-count=2001', base + '..' + head],
    true,
    { maxBytes: 160 * 1024, truncate: true },
  );
  const hashes = own.stdout.trim().split('\n');
  return own.truncated || hashes.length > 2000 || hashes.some((sha) => reverted.has(sha));
}

/** Commit integration and current-content equivalence are different proofs.
 * Normal production evolution must not turn an integrated requirement red.
 * Positive rollback evidence still invalidates that publication. */
export async function publishedRequirement(git: Git, input: PublicationInput): Promise<Publication | undefined> {
  const { base, head, production, paths, changes } = input;
  if (head === production) return { basis: 'identical-tree', rollbackPaths: [] };
  const trees = (await git.text(['rev-parse', head + '^{tree}', production + '^{tree}'])).split('\n');
  if (trees.length !== 2 || !trees.every((oid) => activityObjectId.test(oid))) throw Error('coverage_tree_invalid');
  const productionTreeId = trees[1];
  if (trees[0] === productionTreeId) return { basis: 'identical-tree', rollbackPaths: [] };
  // The same tree is conclusive even for a very large change. Otherwise,
  // missing paths must never hide rollback evidence beyond an inspection limit.
  if (!input.complete) return;
  const integrated = (await git.run(['merge-base', '--is-ancestor', head, production], false)).code === 0;
  const roots = await bundles(git, head, production, paths);
  const generated: Generated = (path, replaced = false) =>
    roots.some(
      (r) =>
        (!replaced || r.replaced) &&
        path.startsWith(r.prefix) &&
        (path.slice(r.prefix.length) === 'index.html' || hashedAsset.test(path.slice(r.prefix.length))),
    );
  if (!integrated) {
    if (!roots.some((root) => root.replaced) || !paths.some((p) => !generated(p))) return;
    if (!(await onlyGeneratedChanges(git, head, production, generated))) return;
  }
  const basis = integrated ? 'integrated' : 'source-integrated';
  if (await needsContentReview(git, input)) return { basis, rollbackPaths: [], review: true };
  const tree = await productionTree(
    git,
    production,
    changes.map((change) => change.path),
  );
  // Publication compares leaf entries, as the previous recursive listing did.
  for (const [name, entry] of tree) if (entry.type === 'tree') tree.delete(name);
  const source = changes.filter((c) => !generated(c.path)),
    rollback = new Set<string>(),
    reversed = new Set<string>();
  const restored = (c: ProductionChange) =>
    missing(c.before) ? !tree.has(c.path) : tree.get(c.path)?.oid === c.before && tree.get(c.path)?.mode === c.oldMode;
  if (source.length && source.every(restored) && (await git.text(['rev-parse', base + '^{tree}'])) === productionTreeId)
    return { basis, rollbackPaths: source.map((c) => c.path) };
  const sizes = await comparisonSizes(
    git,
    source.filter((change) => !restored(change)),
    tree,
  );
  const checks: BlobComparison[] = [];
  for (const change of source) {
    const current = tree.get(change.path);
    if (current?.oid === change.after && current.mode === change.mode) continue;
    // Restoring a deleted housekeeping file beside an integrated requirement is
    // not, by itself, proof that the requirement was rolled back.
    if (missing(change.after)) continue;
    if (restored(change) && !missing(change.before)) {
      reversed.add(change.path);
      continue;
    }
    // A later move, split or retirement is not proof of an unpublished commit.
    // Explicit reverts and a restoration of the original implementation are.
    if (!current) {
      if (missing(change.before)) reversed.add(change.path);
      continue;
    }
    if (current.mode !== change.mode || ['160000', '120000'].includes(change.mode)) continue;
    if ([change.after, current.oid].some((oid) => (sizes.get(oid) ?? Infinity) > maxEvidenceBytes)) continue;
    checks.push({ change, productionOid: current.oid });
  }
  for await (const { change, production: content, committed, patch, follow } of comparisonPatches(
    git,
    input,
    checks,
    sizes,
    'reversal',
  )) {
    if (patch !== undefined && follow !== undefined) {
      const reversal = requirementReversal(patch, follow, committed!, content);
      if (reversal.conflicting) rollback.add(change.path);
      if (reversal.complete) reversed.add(change.path);
    }
  }
  if (source.length && source.every((c) => reversed.has(c.path))) {
    const delta = await git.run(['diff', '--name-only', '--no-renames', '-z', head, production, '--'], true, {
      maxBytes: 256 * 1024,
      truncate: true,
    });
    const scope = new Set(source.map((c) => c.path));
    if (
      !delta.truncated &&
      delta.stdout
        .split('\0')
        .filter(Boolean)
        .every((p) => scope.has(p) || generated(p))
    )
      for (const path of reversed) rollback.add(path);
  }
  return { basis, rollbackPaths: [...rollback] };
}
