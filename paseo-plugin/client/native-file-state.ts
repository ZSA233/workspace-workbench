export type NativeFileTarget = { serverId: string; workspaceId: string; path: string; revision: number };
export type NativeFileContext = { serverId: string; workspaceId: string; focusedPath?: string; openPaths: string[]; focus: string };
const key = (serverId: string, workspaceId: string) => JSON.stringify([serverId, workspaceId]);

/** Ephemeral UI selection, scoped to the native host and conversation. */
export class NativeFileSelections {
  private entries = new Map<string, NativeFileTarget>();
  private dismissed = new Map<string, number>();
  private listeners = new Set<() => void>();
  private focus = '';
  private revision = 0;
  private status: 'pending' | 'ready' | 'unavailable' = 'pending';
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  availability = () => this.status;
  setAvailability(status: typeof this.status) { if (this.status !== status) { this.status = status; this.emit(); } }
  private emit() { this.listeners.forEach(listener => listener()); }
  get(serverId: string, workspaceId: string) {
    const id = key(serverId, workspaceId), entry = this.entries.get(id);
    return entry && this.dismissed.get(id) !== entry.revision ? entry : undefined;
  }
  observe(context: NativeFileContext) {
    const id = key(context.serverId, context.workspaceId), previous = this.entries.get(id);
    let changed = false;
    if (previous && !context.openPaths.includes(previous.path)) { this.entries.delete(id); this.dismissed.delete(id); changed = true; }
    const focus = JSON.stringify([id, context.focus, context.focusedPath]);
    if (context.focusedPath && context.openPaths.includes(context.focusedPath) && (focus !== this.focus || !this.entries.has(id))) {
      this.entries.delete(id);
      this.entries.set(id, { serverId: context.serverId, workspaceId: context.workspaceId, path: context.focusedPath, revision: ++this.revision });
      this.dismissed.delete(id); changed = true;
      if (this.entries.size > 64) { const oldest = this.entries.keys().next().value!; this.entries.delete(oldest); this.dismissed.delete(oldest); }
    }
    this.focus = focus;
    if (changed) this.emit();
  }
  dismiss(target: NativeFileTarget) { const id = key(target.serverId, target.workspaceId); this.dismissed.set(id, target.revision); this.emit(); }
  clear() { this.entries.clear(); this.dismissed.clear(); this.focus = ''; this.emit(); }
}
export const nativeFileSelections = new NativeFileSelections();
