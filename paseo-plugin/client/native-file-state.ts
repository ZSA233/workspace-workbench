export type NativeFileTarget = { serverId: string; workspaceId: string; path: string; revision: number; preview?: boolean };
export type NativeFileContext = { serverId: string; workspaceId: string; focusedPath?: string; openPaths: string[]; focus: string; preview?: boolean; passive?: boolean };
const key = (serverId: string, workspaceId: string) => JSON.stringify([serverId, workspaceId]);

/** Ephemeral UI selection, scoped to the native host and conversation. */
export class NativeFileSelections {
  private entries = new Map<string, NativeFileTarget>();
  private dismissed = new Map<string, number>();
  private listeners = new Set<() => void>();
  private focus = '';
  private context = '';
  private wasPreview = false;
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
    const id = key(context.serverId, context.workspaceId);
    let previous = this.entries.get(id);
    let changed = false;
    if (previous && !previous.preview && !context.openPaths.includes(previous.path)) { this.entries.delete(id); this.dismissed.delete(id); previous = undefined; changed = true; }
    const focus = JSON.stringify([id, context.focus, context.focusedPath]);
    // Compact file previews must be dismissed to reach Workbench. Uncovering
    // an older main pane is not a new file selection by the user.
    const leavingPreview = this.context === id && this.wasPreview && !context.preview;
    if (context.focusedPath && context.openPaths.includes(context.focusedPath) && (!context.passive || !previous) && !leavingPreview && (focus !== this.focus || !this.entries.has(id))) {
      this.entries.delete(id);
      this.entries.set(id, { serverId: context.serverId, workspaceId: context.workspaceId, path: context.focusedPath, revision: ++this.revision, ...(context.preview ? { preview: true } : {}) });
      this.dismissed.delete(id); changed = true;
      if (this.entries.size > 64) { const oldest = this.entries.keys().next().value!; this.entries.delete(oldest); this.dismissed.delete(oldest); }
    }
    this.focus = focus;
    this.context = id; this.wasPreview = !!context.preview;
    if (changed) this.emit();
  }
  dismiss(target: NativeFileTarget) { const id = key(target.serverId, target.workspaceId); this.dismissed.set(id, target.revision); this.emit(); }
  clear() { this.entries.clear(); this.dismissed.clear(); this.focus = ''; this.context = ''; this.wasPreview = false; this.emit(); }
}
export const nativeFileSelections = new NativeFileSelections();
