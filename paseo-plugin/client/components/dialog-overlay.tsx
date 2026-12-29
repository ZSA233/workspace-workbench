import {createContext,useContext,useEffect,useRef,type ReactNode,type RefObject} from 'react';
import {Modal as NativeModal,Platform,type View} from 'react-native';

const DialogChildren = createContext<{ current: number } | null>(null);
function useChildDialog() {
  const parent = useContext(DialogChildren);
  useEffect(() => {
    if (!parent) return;
    parent.current += 1;
    return () => { parent.current -= 1; };
  }, [parent]);
}

/** Share keyboard, focus and nested dismissal rules across full-screen previews and dialogs. */
export function DialogOverlay({onClose,children}:{
  onClose():void;
  children(container:RefObject<View|null>,dismiss:()=>void):ReactNode;
}){
  const container = useRef<View>(null), close = useRef(onClose), childrenCount = useRef(0); close.current = onClose;
  useChildDialog();
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const target = (globalThis as any).document, previous = target?.activeElement;
    const focusable = () => Array.from((container.current as any)?.querySelectorAll('button, input, textarea, select, [tabindex]') || [])
      .filter((element: any) => element.tabIndex >= 0 && !element.disabled && element.getAttribute('aria-disabled') !== 'true' && element.getClientRects().length) as any[];
    const frame = (globalThis as any).requestAnimationFrame?.(() => {
      // Don't steal focus if a child has already focused the image or a control.
      if (!(container.current as any)?.contains?.(target?.activeElement)) focusable()[0]?.focus();
    });
    const key = (event: any) => {
      if (childrenCount.current) return;
      // An attachment may open a host modal above this surface. Its own Escape
      // handler owns that key until focus returns to this dialog.
      const focusedDialog = target?.activeElement?.closest?.('[role="dialog"]');
      if (focusedDialog && focusedDialog !== container.current && !focusedDialog.contains(container.current)) return;
      if (event.key === 'Tab') {
        const items = focusable(), index = items.indexOf(target.activeElement);
        if (items.length && (index < 0 || event.shiftKey && index === 0 || !event.shiftKey && index === items.length - 1)) {
          event.preventDefault(); items[event.shiftKey ? items.length - 1 : 0].focus();
        }
      }
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close.current(); }
    };
    target?.addEventListener('keydown', key, true);
    return () => { (globalThis as any).cancelAnimationFrame?.(frame); target?.removeEventListener('keydown', key, true); if (previous?.isConnected) previous.focus?.(); };
  }, []);
  // Web Escape is handled above. The host can deliver a second native close
  // after a child unmounts; only native hardware-back uses this callback.
  return <NativeModal transparent visible onRequestClose={() => { if (Platform.OS !== 'web' && !childrenCount.current) onClose(); }} animationType="none"><DialogChildren.Provider value={childrenCount}>
    {children(container,()=>{if(!childrenCount.current)onClose();})}
  </DialogChildren.Provider></NativeModal>;
}
