import { useEffect } from "react";
import { useContextMenu } from "@/components/ui/context-menu";

// The Web drag driver captures the pointer after 180 ms, before browsers send
// contextmenu. Touch events still target the original chip. Decide on release
// so a user can start dragging even after a long pause.
export function TabHoldMenu() {
  const { triggerRef, setOpen, setAnchorRect } = useContextMenu();
  useEffect(() => {
    const node = triggerRef.current as unknown as HTMLElement | null;
    if (!node) return;
    let down: { id: number; x: number; y: number; time: number } | null = null;
    const cancel = () => { down = null; };
    const start = (event: TouchEvent) => {
      const t = event.touches[0];
      down = event.touches.length === 1 && t
        ? { id: t.identifier, x: t.clientX, y: t.clientY, time: event.timeStamp }
        : null;
    };
    const move = (event: TouchEvent) => {
      const t = event.touches[0];
      if (!down || !t || event.touches.length !== 1 || t.identifier !== down.id ||
          Math.hypot(t.clientX - down.x, t.clientY - down.y) > 6) cancel();
    };
    const end = (event: TouchEvent) => {
      const origin = down;
      cancel();
      const t = event.changedTouches[0];
      if (!origin || !t || event.touches.length || t.identifier !== origin.id ||
          event.timeStamp - origin.time < 500 ||
          Math.hypot(t.clientX - origin.x, t.clientY - origin.y) > 6) return;
      if (event.cancelable) event.preventDefault();
      setAnchorRect({ x: t.pageX, y: t.pageY, width: 0, height: 0 });
      setOpen(true);
    };
    const context = (event: MouseEvent) => {
      if (!down) return;
      event.preventDefault();
      event.stopPropagation();
    };
    node.addEventListener("touchstart", start, { passive: true });
    node.addEventListener("touchmove", move, { passive: true });
    node.addEventListener("touchcancel", cancel);
    node.addEventListener("touchend", end, { passive: false });
    node.addEventListener("contextmenu", context);
    return () => {
      node.removeEventListener("touchstart", start);
      node.removeEventListener("touchmove", move);
      node.removeEventListener("touchcancel", cancel);
      node.removeEventListener("touchend", end);
      node.removeEventListener("contextmenu", context);
    };
  }, [triggerRef, setOpen, setAnchorRect]);
  return null;
}
