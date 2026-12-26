type Edit = { start: number; removed: string[]; added: string[]; next: number };

/** Read the positions of actual edits, without treating unchanged patch context
 * as requirement content. Malformed/truncated/non-text patches cannot prove coverage. */
function edits(patch: string): Edit[] | undefined {
  if (/\0|\ufffd|Binary files|GIT binary patch|^\\ No newline/m.test(patch)) return;
  const result: Edit[] = [];
  let old = 0,
    next = 0,
    oldLeft = 0,
    nextLeft = 0,
    current: Edit | undefined,
    started = false;
  const flush = () => {
    if (current) {
      result.push(current);
      current = undefined;
    }
  };
  for (const line of patch.split('\n')) {
    const header = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (header) {
      if (oldLeft || nextLeft) return;
      flush();
      oldLeft = Number(header[2] ?? 1);
      nextLeft = Number(header[4] ?? 1);
      old = Number(header[1]) - (oldLeft ? 1 : 0);
      next = Number(header[3]) - (nextLeft ? 1 : 0);
      started = true;
      continue;
    }
    if (!oldLeft && !nextLeft) continue;
    if (!started || !/^[-+ ]/.test(line)) return;
    if (line[0] === ' ') {
      flush();
      if (--oldLeft < 0 || --nextLeft < 0) return;
      old++;
      next++;
    } else {
      current ||= { start: old, next, removed: [], added: [] };
      if (line[0] === '-') {
        if (--oldLeft < 0) return;
        current.removed.push(line.slice(1));
        old++;
      } else {
        if (--nextLeft < 0) return;
        current.added.push(line.slice(1));
        next++;
      }
    }
  }
  if (oldLeft || nextLeft) return;
  flush();
  return result;
}
const lines = (text: string) => {
  const value = text.split('\n');
  if (value.at(-1) === '') value.pop();
  return value;
};
// Match whole lines with the native substring search. Count overlapping
// occurrences too: two copies sharing a context line are still ambiguous.
function lineOccurrences(lines: string[]) {
  const document = lines.length ? '\n' + lines.join('\n') + '\n' : '\n';
  return (fragment: string[]) => {
    if (!fragment.length) return 0;
    const find = '\n' + fragment.join('\n') + '\n';
    const first = document.indexOf(find);
    if (first < 0) return 0;
    return document.indexOf(find, first + 1) < 0 ? 1 : 2;
  };
}

/** Verify net text hunks against the current production blob. Ambiguity never means shipped. */
export function textPatchCoverage(patch: string, production: string): 'covered' | 'pending' | 'unknown' {
  if (
    production.includes('\0') ||
    production.includes('\ufffd') ||
    /\0|\ufffd|Binary files|GIT binary patch/.test(patch)
  )
    return 'unknown';
  const hunks: Array<{ old: string[]; next: string[] }> = [];
  let hunk: (typeof hunks)[number] | undefined;
  for (const line of patch.split('\n')) {
    if (line.startsWith('@@ ')) {
      hunk = { old: [], next: [] };
      hunks.push(hunk);
    } else if (hunk && /^[ +-]/.test(line)) {
      if (line[0] !== '+') hunk.old.push(line.slice(1));
      if (line[0] !== '-') hunk.next.push(line.slice(1));
    }
  }
  if (!hunks.length) return 'unknown';
  const occurrences = lineOccurrences(production.split('\n'));
  let pending = false;
  for (const part of hunks) {
    const next = occurrences(part.next),
      old = occurrences(part.old);
    if (next === 1 && old === 0) continue;
    if (old === 1 && next === 0) {
      pending = true;
      continue;
    }
    return 'unknown';
  }
  return pending ? 'pending' : 'covered';
}

/** A second, positional proof for changed context and rewritten commit IDs.
 * All requirement lines must survive at their mapped location in the current
 * production file. Changes through those lines, ambiguous copies, restoration
 * of removed lines, and edits at a deletion boundary are deliberately rejected. */
export function retainedRequirementEdits(
  requirementPatch: string,
  laterPatch: string,
  committed: string,
  production: string,
): boolean {
  if ([committed, production].some((text) => text.includes('\0') || text.includes('\ufffd'))) return false;
  const own = edits(requirementPatch),
    later = edits(laterPatch);
  if (!own?.length || !later || own.length > 256 || later.length > 256) return false;
  const source = lines(committed),
    target = lines(production);
  const sourceCount = lineOccurrences(source),
    targetCount = lineOccurrences(target);
  for (const change of own) {
    const start = change.next,
      end = start + change.added.length;
    if (change.added.some((line, n) => source[start + n] !== line)) return false;
    let shift = 0;
    for (const follow of later) {
      const a = follow.start,
        b = a + follow.removed.length;
      if (!change.added.length) {
        if (a <= start && b >= start) return false;
      } else {
        if (follow.removed.length && a < end && b > start) return false;
        if (!follow.removed.length && a > start && a < end) return false;
        // Even when the new lines survive, reintroducing removed requirement
        // lines beside them can undo a replacement or create conflicting copies.
        if ((b === start || a === end) && change.removed.some((line) => follow.added.includes(line))) return false;
      }
      if (b <= start) shift += follow.added.length - follow.removed.length;
    }
    if (change.added.length) {
      if (
        !change.added.some((line) => line.trim()) ||
        sourceCount(change.added) !== 1 ||
        targetCount(change.added) !== 1
      )
        return false;
      if (change.added.some((line, n) => target[start + shift + n] !== line)) return false;
    } else {
      // A deletion has no surviving new line. Require an unchanged, unique
      // boundary on both sides rather than interpreting absence anywhere as proof.
      const left = Math.max(0, start - 1),
        right = Math.min(source.length, start + 1),
        boundary = source.slice(left, right);
      if (
        !boundary.length ||
        sourceCount(boundary) !== 1 ||
        targetCount(boundary) !== 1 ||
        boundary.some((line, n) => target[left + shift + n] !== line)
      )
        return false;
    }
  }
  return true;
}

/** Positive evidence of a reverse edit at its original location. Mere changes
 * to an integrated line (refactoring, version bumps) are not a rollback. */
export function requirementReversal(
  requirementPatch: string,
  laterPatch: string,
  committed: string,
  production: string,
): { complete: boolean; conflicting: boolean } {
  const own = edits(requirementPatch),
    later = edits(laterPatch);
  if (!own || !later || own.length > 256 || later.length > 256) return { complete: false, conflicting: false };
  const sourceCount = lineOccurrences(lines(committed)),
    targetCount = lineOccurrences(lines(production));
  const hasText = (part: string[]) => part.some((line) => /[\p{L}\p{N}]/u.test(line));
  const meaningful = own.filter((c) => hasText(c.removed) || hasText(c.added));
  let reversed = 0,
    conflicting = false;
  for (const change of meaningful) {
    const start = change.next,
      end = start + change.added.length;
    let reverse = false;
    const removed = hasText(change.removed) && !sourceCount(change.removed);
    const added = hasText(change.added);
    for (const follow of later) {
      const a = follow.start,
        b = a + follow.removed.length;
      if (a > end || b < start) continue;
      if (removed && lineOccurrences(follow.added)(change.removed)) {
        const retained = targetCount(change.added);
        if (added && retained === 1 && sourceCount(change.added) === 1) conflicting = true;
        if (!retained) reverse = true;
      }
      if (!change.removed.length && added && a <= start && b >= end && !follow.added.length) reverse = true;
    }
    if (reverse) reversed++;
  }
  return { complete: meaningful.length > 0 && reversed === meaningful.length, conflicting };
}
