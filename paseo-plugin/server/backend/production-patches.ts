import type { Git } from './git.ts';
import { comparisonContent, type BlobComparison } from './production-tree.ts';

type Revisions = { base: string; head: string; production: string };
const patchBytes = 32 * 1024;
const windowSize = 16;
const common = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames'];
const laterArgs = [...common, '--diff-algorithm=myers', '--unified=0'];

async function singlePatch(git: Git, args: string[]) {
  const patch = await git.run(args, true, { maxBytes: patchBytes, truncate: true });
  return patch.truncated ? undefined : patch.stdout;
}

export function laterPatch(git: Git, { change, productionOid }: BlobComparison) {
  return singlePatch(git, [...laterArgs, change.after, productionOid]);
}

// Match each patch to the exact path AND full pair of blob IDs. A hunk line
// starts with a space, + or -, so its text cannot introduce a new file header.
// Quoted names, tree replacements or incomplete frames retain the single-file
// reader. Never infer correspondence from Git output order.
async function patchWindow(git: Git, checks: BlobComparison[], args: string[], later = false) {
  const eligible = checks.filter(({ change }) => !/["\\\x00-\x1f\x7f-\uffff]/.test(change.path));
  if (eligible.length < 2) return;
  const names = eligible.map(({ change }) => change.path);
  if (names.reduce((sum, path) => sum + Buffer.byteLength(path) + 1, 0) > 64 * 1024) return;
  const raw = await git.run(
    [...args, '--no-color', '--full-index', '--src-prefix=a/', '--dst-prefix=b/', '--', ...names],
    true,
    { maxBytes: patchBytes * eligible.length, truncate: true },
  );
  if (raw.truncated || !raw.stdout.endsWith('\n')) return;
  const expected = new Map(eligible.map((c) => ['diff --git a/' + c.change.path + ' b/' + c.change.path, c]));
  const patches = new Map<string, string>();
  for (const part of raw.stdout.split(/(?=^diff --git )/m)) {
    const item = expected.get(part.slice(0, part.indexOf('\n')));
    if (!item || patches.has(item.change.path)) return;
    const ids = part.match(/^index ([a-f0-9]+)\.\.([a-f0-9]+)(?: \d+)?$/m);
    const { change, productionOid } = item;
    if (!ids || ids[1] !== (later ? change.after : change.before) || ids[2] !== (later ? productionOid : change.after))
      return;
    // The old path applies a 32 KiB limit per file. Also keep comparing
    // individual blobs if a path attribute hides what Git treats as binary.
    if (Buffer.byteLength(part) > patchBytes || (later && /^Binary files /m.test(part))) return;
    patches.set(change.path, part);
  }
  if (patches.size === expected.size) return patches;
}

export async function* comparisonPatches(
  git: Git,
  { base, head, production }: Revisions,
  checks: BlobComparison[],
  sizes: Map<string, number>,
  mode: 'equivalence' | 'reversal',
) {
  const review = mode === 'reversal';
  const ownArgs = [...common, review ? '--unified=0' : '--unified=3', base, head];
  for (let start = 0; start < checks.length; start += windowSize) {
    const batch = checks.slice(start, start + windowSize);
    const own = await patchWindow(git, batch, ownArgs);
    const later = review ? await patchWindow(git, batch, [...laterArgs, head, production], true) : undefined;
    for await (const content of comparisonContent(git, batch, sizes, review)) {
      const path = content.change.path;
      const patch = own?.get(path) ?? (await singlePatch(git, [...ownArgs, '--', path]));
      const follow = review && patch !== undefined ? (later?.get(path) ?? (await laterPatch(git, content))) : undefined;
      yield { ...content, patch, follow };
    }
  }
}
