import { MIN_SECTION_HEIGHT, type ObserverSectionId, type ObserverSectionLayout } from "./model.ts";

const sections = ["repositories", "graph", "changes"] as const;
export const gitBodyPadding = { paddingTop: 9, paddingBottom: 14 };
export const sectionViewportGap = 4;
const singleRowHeight = 38; // One repository row and its top inset.
const autoChangesHeight = 120; // Four files when the graph has no manual size.

export function sectionGaps(layout: ObserverSectionLayout) {
  return sections.reduce((sum, id) => sum + (layout[id].collapsed ? 0 : sectionViewportGap), 0);
}

export function allocateSections(
  height: number,
  layout: ObserverSectionLayout,
  chromeHeight = 132,
  contentHeights: Partial<Record<ObserverSectionId, number>> = {},
) {
  const open = sections.filter(id => !layout[id].collapsed);
  const budget = Math.floor(height - chromeHeight);
  const sizes = { repositories: 0, graph: 0, changes: 0 };
  const resizeLimits = { repositories: 0, graph: 0, changes: 0 };
  const outerScroll = budget < open.length * singleRowHeight;

  // Even on a short screen, the entire history must never sit between
  // the graph header and the only control that can reopen the file list.
  if (open.length && budget < open.length * MIN_SECTION_HEIGHT) {
    const compact = Math.max(singleRowHeight, Math.floor(budget / open.length));
    for (const id of open) sizes[id] = compact;
    return { sizes, resizeLimits, outerScroll };
  }

  let remaining = budget;
  for (const [index, id] of open.entries()) {
    const later = open.length - index - 1;
    if (!later) {
      sizes[id] = remaining;
      break;
    }

    const limit = Math.min(600, remaining - later * MIN_SECTION_HEIGHT);
    if (limit > MIN_SECTION_HEIGHT) resizeLimits[id] = limit;
    const manual = layout[id].height;
    const auto = Math.min(contentHeights[id] || Infinity, id === "repositories" ? 220 : 280);
    const reserve = id === "graph" && !manual ? Math.min(autoChangesHeight, Math.floor(remaining / 3)) : 0;
    sizes[id] = Math.max(MIN_SECTION_HEIGHT, Math.min(manual || auto, limit, remaining - reserve));
    remaining -= sizes[id];
  }
  return { sizes, resizeLimits, outerScroll };
}
