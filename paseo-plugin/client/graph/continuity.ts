import type { CommitNode } from '../model.ts';
import { GRAPH_BORDER, GRAPH_ROW_HEIGHT, GRAPH_TOP_MARGIN } from './constants.ts';

/** Reveal a new selection, or keep a visible row in a shrinking graph.
 * Do not chase an old selection the user has scrolled away from. */
export function selectedCommitOffset(index: number, offset: number, height: number, previousHeight?: number): number {
  if (index < 0 || height < GRAPH_ROW_HEIGHT) return offset;
  const top = GRAPH_TOP_MARGIN + GRAPH_BORDER + index * GRAPH_ROW_HEIGHT;
  const bottom = top + GRAPH_ROW_HEIGHT;
  if (previousHeight !== undefined &&
      (height >= previousHeight || top >= offset + previousHeight || bottom <= offset)) return offset;
  return Math.min(top, Math.max(offset, bottom - height));
}

/** A graph response is an authoritative prefix, not an append-only page. */
export function uniqueCommits(nodes: CommitNode[]): CommitNode[] {
  const seen = new Set<string>();
  return nodes.filter(node => {
    if (seen.has(node.sha)) return false;
    seen.add(node.sha);
    return true;
  });
}

/** Preserve the first visible row, or its nearest surviving neighbour. */
export function anchoredOffset(before: readonly string[], after: readonly string[], offset: number, rowHeight: number): number {
  if (!before.length || !after.length) return 0;
  const index = Math.min(before.length - 1, Math.max(0, Math.floor(offset / rowHeight)));
  const remainder = Math.max(0, offset - index * rowHeight);
  for (let distance = 0; distance < before.length; distance++) {
    for (const candidate of distance ? [index + distance, index - distance] : [index]) {
      if (candidate < 0 || candidate >= before.length) continue;
      const next = after.indexOf(before[candidate]);
      if (next !== -1) return next * rowHeight + Math.min(remainder, rowHeight - 1);
    }
  }
  return 0;
}
