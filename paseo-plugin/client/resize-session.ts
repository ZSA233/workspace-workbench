import { allocateSections } from "./section-allocation.ts";
import { MIN_SECTION_HEIGHT, type ObserverSectionId, type ObserverSectionLayout } from "./model.ts";

export function beginResize(id: ObserverSectionId, height: number, chrome: number, layout: ObserverSectionLayout, content: Record<string, number>) {
  const initial = allocateSections(height, layout, chrome, content);
  const max = initial.resizeLimits[id];
  if (!max) return null;
  return {
    id, initial,
    update(dy: number) {
      const value = Math.round(Math.max(MIN_SECTION_HEIGHT, Math.min(max, initial.sizes[id] + dy)));
      const next = { ...layout, [id]: { ...layout[id], height: value } };
      return { value, allocation: allocateSections(height, next, chrome, content) };
    },
  };
}
