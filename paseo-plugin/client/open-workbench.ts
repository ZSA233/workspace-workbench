export function contextSurfacePrefix(workspaceId: string): string {
  // Fixed-width UTF-16 encoding is collision-free, including non-ASCII IDs.
  const encode = (value: string) => value.split("").map((char) => char.charCodeAt(0).toString(16).padStart(4, "0")).join("");
  return `workspace-workbench-context-${encode(workspaceId)}-`;
}

export function workbenchDestination(platform: string, workspaceId: string, agentId?: string) {
  return platform === "web"
    ? { kind: "panel" as const, id: agentId ? "workspace-workbench-agent" : "workspace-workbench-workspace", options: { workspaceId, ...(agentId ? { agentId } : {}), location: "explorer" as const } }
    : { kind: "surface" as const, id: `${contextSurfacePrefix(workspaceId)}${contextSurfacePrefix(agentId || "")}` };
}

// Initialization should use plain closures, not dynamically evaluated class
// constructors. This also keeps the entrypoint free of class-field helpers.
export function createOpenGuard() {
  let lastKey = "";
  let lastAt = 0;
  return {
    allow(key: string, now = Date.now()): boolean {
      if (key === lastKey && now - lastAt < 400) return false;
      lastKey = key;
      lastAt = now;
      return true;
    },
  };
}

type Layout = {
  get?(): { panes: readonly { kind: string; activeTabId: string | null }[];
    tabs: readonly { id: string; panelId: string; params: {agentId?: string} }[] };
  focus?(id: string): void;
  open(target: { panelId: string; params?: { agentId: string } },
    options: { placement: { type: "explorer" }; intent: "reveal" }): unknown;
};
type PanelClient = {
  workspaceLayout?(workspaceId: string): Layout;
  openPanel(id: string, opts: { workspaceId: string; agentId?: string; location: "explorer" }): void;
};

// Bind to the contributing host. Explicit agent actions retain the host's
// checked agent target; a normal home never inherits the last conversation.
export function revealWorkbench(client: PanelClient, workspaceId: string, agentId?: string) {
  if (!workspaceId) return;
  const panelId = agentId ? "workspace-workbench-agent" : "workspace-workbench-workspace";
  const layout = client.workspaceLayout?.(workspaceId);
  if (!layout || typeof layout.open !== "function") {
    client.openPanel(panelId, { workspaceId, ...(agentId ? {agentId} : {}), location: "explorer" });
    return;
  }
  const state = layout.get?.();
  const current = state?.panes.find(p => p.kind === "explorer")?.activeTabId;
  const selected = current && state?.tabs.find(t => t.id === current &&
    t.panelId === "workspace-workbench-paseo/" + panelId && t.params?.agentId === agentId);
  if (selected && layout.focus) {
    layout.focus(selected.id);
    return;
  }
  layout.open({ panelId, ...(agentId ? { params: { agentId } } : {}) },
    { placement: { type: "explorer" }, intent: "reveal" });
}
