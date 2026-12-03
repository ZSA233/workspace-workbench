export type ConversationContext = { serverId: string; workspaceId: string; agentId: string };

/** One visible conversation, never a roster of the host's sessions. */
export class ConversationFocus {
  private current: ConversationContext | undefined;
  private listeners = new Set<() => void>();
  get = () => this.current;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  set(context: ConversationContext | undefined) {
    if (JSON.stringify(this.current) === JSON.stringify(context)) return;
    this.current = context;
    for (const listener of this.listeners) listener();
  }
}

export const visibleConversation = new ConversationFocus();
