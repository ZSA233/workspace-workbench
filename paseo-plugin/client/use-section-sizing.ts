import { useEffect, useRef, useState } from "react";
import { allocateSections, gitBodyPadding, sectionGaps } from "./section-allocation";
import { touchInput } from "./input-mode";
import { beginResize } from "./resize-session";
import type { ObserverSectionId, ObserverSectionLayout } from "./model";

export function useSectionSizing(
  height: number, width: number, identity: string, layout: ObserverSectionLayout,
  commit: (id: ObserverSectionId, patch: { height: number }) => void,
) {
  // Only headers, details and notices need measurement. Gaps appear and
  // disappear with their viewports, so account for them in the same render.
  // First paint reserves three headers, three 10px margins and one divider.
  const [fixedHeight, setFixedHeight] = useState(() => 3 * (touchInput() ? 44 : 34) + 31);
  const gaps = sectionGaps(layout);
  const chrome = fixedHeight + gaps + gitBodyPadding.paddingTop + gitBodyPadding.paddingBottom;
  const [content, setContent] = useState<Record<string, number>>({});
  const [preview, setPreview] = useState<ReturnType<typeof allocateSections> | null>(null);
  const session = useRef<ReturnType<typeof beginResize>>(null);
  const frame = useRef<ReturnType<typeof requestAnimationFrame> | null>(null);
  const pendingDy = useRef(0);
  const latest = useRef({ height, width, identity, layout, commit, chrome, content });
  latest.current = { height, width, identity, layout, commit, chrome, content };
  const controller = useRef<{
    begin(id: ObserverSectionId): boolean; move(dy: number): void; finish(dy: number): void; cancel(): void;
  } | null>(null);
  if (!controller.current) {
    const clearFrame = () => { if (frame.current !== null) cancelAnimationFrame(frame.current); frame.current = null; };
    controller.current = {
      begin(id) {
        const v = latest.current;
        session.current = beginResize(id, v.height, v.chrome, v.layout, v.content);
        if (!session.current) return false;
        pendingDy.current = 0;
        setPreview(session.current.initial);
        return true;
      },
      move(dy) {
        pendingDy.current = dy;
        if (frame.current !== null) return;
        frame.current = requestAnimationFrame(() => {
          frame.current = null;
          if (session.current) setPreview(session.current.update(pendingDy.current).allocation);
        });
      },
      finish(dy) {
        clearFrame();
        pendingDy.current = dy;
        const active = session.current;
        session.current = null;
        // Other sections can temporarily fill space left by a folded list.
        // Never persist that space as their preferred size.
        if (active) {
          const { value } = active.update(dy);
          if (value !== active.initial.sizes[active.id]) latest.current.commit(active.id, { height: value });
        }
        setPreview(null);
      },
      cancel() { clearFrame(); pendingDy.current = 0; session.current = null; setPreview(null); },
    };
  }
  useEffect(() => { controller.current!.cancel(); }, [height, width, identity, layout.repositories.collapsed, layout.graph.collapsed, layout.changes.collapsed]);
  useEffect(() => () => { if (frame.current !== null) cancelAnimationFrame(frame.current); session.current = null; }, []);
  const allocation = preview || allocateSections(height, layout, chrome, content);
  return {
    ...allocation,
    dragging: preview !== null,
    ...controller.current,
    measureContent(id: ObserverSectionId, value: number) {
      if (session.current || preview || id === 'changes') return;
      const rounded = Math.round(value);
      setContent((current) => current[id] === rounded ? current : { ...current, [id]: rounded });
    },
    measureLayout(total: number) {
      if (session.current || preview) return;
      const used = Object.values(allocation.sizes).reduce((sum, size) => sum + size, 0);
      const measured = Math.ceil(total - used - gaps);
      if (measured > 0) setFixedHeight(measured);
    },
  };
}
