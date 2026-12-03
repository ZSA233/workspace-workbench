import { nativeFileSelections, type NativeFileContext } from './native-file-state.ts';
import { visibleConversation, type ConversationContext } from './composer-context.ts';

// Paseo does not currently publish an active native-file observer. Keep all
// private frontend knowledge here and fail closed when its shapes change.
type RecordValue = Record<string, any>;
const record = (value: unknown): value is RecordValue => !!value && typeof value === 'object' && !Array.isArray(value);
const signatures = {
  layout: ['useWorkspaceLayoutStore', 'findPaneById', 'collectAllTabs'],
  route: ['parseHostWorkspaceRouteFromPathname'],
  identity: ['normalizeWorkspaceOpaqueId', 'resolveWorkspaceMapKeyByIdentity'],
  keys: ['buildWorkspaceTabPersistenceKey'],
  sessions: ['useSessionStore', 'normalizeWorkspaceDescriptor'],
};
type ModuleIds = Record<keyof typeof signatures, number>;
type Store = { getState(): RecordValue; subscribe(handler: () => void): () => void };
export type NativeFileModules = {
  layouts: Store;
  sessions: Store;
  route(pathname: string): unknown;
  workspaceKey(input: { workspaces: Map<string, unknown>; workspaceId: string }): string | null;
  persistenceKey(input: { serverId: string; workspaceId: string }): string;
};

export function nativeFileEntryUrl(scripts: ArrayLike<{ src: string; defer?: boolean }>, base: string): string {
  const origin = new URL(base).origin;
  const entries = Array.from(scripts).flatMap(script => {
    try { const url = new URL(script.src, base); return url.origin === origin && /\/_expo\/static\/js\/web\/index-[a-f\d]+\.js$/.test(url.pathname) ? [{ url: url.href, deferred: script.defer === true }] : []; }
    catch { return []; }
  });
  const deferred = entries.filter(entry => entry.deferred), candidates = deferred.length ? deferred : entries;
  if (candidates.length !== 1) throw Error('Native file context is unavailable');
  return candidates[0].url;
}

export function nativeFileModuleIds(source: string): ModuleIds {
  const chunks = source.split(/(?=__d\(function\()/), ids = {} as ModuleIds;
  for (const [key, names] of Object.entries(signatures)) {
    const matches = chunks.filter(chunk => chunk.startsWith('__d(function(') && names.every(name => new RegExp(`(?:Object\\.defineProperty\\([^,]+,["']${name}["']|\\.${name}\\s*=)`).test(chunk)))
      .map(chunk => chunk.match(/\},(\d+),\[[\d,]*\]\);/)).filter(Boolean);
    if (matches.length !== 1) throw Error('Native file context is unavailable');
    ids[key as keyof ModuleIds] = Number(matches[0]![1]);
  }
  return ids;
}

/** A file sheet wins over pane focus; opening Workbench preserves the last
 * selected file only while that exact native file tab still exists. */
function readNativeLayout(modules: NativeFileModules, pathname: string) {
  const route = modules.route(pathname);
  if (!record(route) || typeof route.serverId !== 'string' || typeof route.workspaceId !== 'string') return;
  const session = modules.sessions.getState().sessions?.[route.serverId];
  if (!(session?.workspaces instanceof Map)) return;
  const workspaceKey = modules.workspaceKey({ workspaces: session.workspaces, workspaceId: route.workspaceId });
  const workspace = workspaceKey && session.workspaces.get(workspaceKey);
  if (!workspace || typeof workspace.id !== 'string' || workspace.id !== route.workspaceId) return;
  const key = modules.persistenceKey({ serverId: route.serverId, workspaceId: workspaceKey! });
  const state = modules.layouts.getState(), layout = state.layoutByWorkspace?.[key];
  if (!record(layout)) return;
  const panes: RecordValue[] = [];
  const visit = (node: unknown, depth = 0): boolean => {
    if (!record(node) || depth > 16 || panes.length > 256) return false;
    if (node.kind === 'pane' && record(node.pane) && Array.isArray(node.pane.tabs)) { panes.push(node.pane); return true; }
    return node.kind === 'group' && Array.isArray(node.group?.children) && node.group.children.every((child: unknown) => visit(child, depth + 1));
  };
  if (!visit(layout.root)) return;
  const sheets = state.sheetsByWorkspace?.[key] ?? [];
  if (!Array.isArray(sheets) || sheets.some(sheet => !record(sheet?.tab))) return;
  return { route, workspace, layout, panes, sheets };
}

export function readNativeFileContext(modules: NativeFileModules, pathname: string): NativeFileContext | undefined {
  const context = readNativeLayout(modules, pathname);
  if (!context) return;
  const { route, workspace, layout, panes, sheets } = context;
  const active = (pane: RecordValue) => pane.tabs.find((tab: any) => tab.tabId === pane.focusedTabId);
  const tabs = [...panes.flatMap(pane => pane.tabs), ...sheets.map(sheet => sheet.tab)];
  const file = (tab: any) => tab?.target?.kind === 'file' && typeof tab.target.path === 'string' && tab.target.path.length > 0 && tab.target.path.length <= 32768;
  const focusedPane = panes.find(pane => pane.id === layout.focusedPaneId && !pane.hidden);
  const focused = sheets.at(-1)?.tab || (focusedPane && active(focusedPane));
  // At initial plugin load, the Explorer can already own focus while the
  // single main file preview remains visible beside it.
  const visible = panes.filter(pane => !pane.hidden).map(active).filter(file);
  const workbench = focused?.target?.kind === 'plugin' && focused.target.pluginId === 'workspace-workbench-paseo';
  const underlyingSheet = workbench ? sheets.slice(0, -1).map(sheet => sheet.tab).filter(file).at(-1) : undefined;
  const fallback = workbench ? underlyingSheet || (visible.length === 1 ? visible[0] : undefined) : undefined;
  const selected = file(focused) ? focused : fallback;
  return { serverId: route.serverId, workspaceId: workspace.id,
    openPaths: tabs.filter(file).map(tab => tab.target.path), focusedPath: selected?.target.path,
    preview: !!selected && (selected === sheets.at(-1)?.tab || selected === underlyingSheet), passive: !!fallback,
    focus: JSON.stringify([layout.focusedPaneId, focused?.tabId, selected?.tabId]) };
}

/** Uses the same bounded, shape-checked layout adapter as native file selection.
 * A unique visible chat may remain active while its Explorer owns focus. */
export function readNativeConversationContext(modules: NativeFileModules, pathname: string): ConversationContext | undefined {
  const context = readNativeLayout(modules, pathname);
  if (!context) return;
  const { route, workspace, layout, panes, sheets } = context;
  const active = (pane: RecordValue) => pane.tabs.find((tab: any) => tab.tabId === pane.focusedTabId);
  const agent = (tab: any) => tab?.target?.kind === 'agent' && typeof tab.target.agentId === 'string'
    && tab.target.agentId.length > 0 && tab.target.agentId.length <= 1024;
  const pane = panes.find(pane => pane.id === layout.focusedPaneId && !pane.hidden);
  const focused = sheets.at(-1)?.tab || (pane && active(pane));
  const visible = panes.filter(pane => !pane.hidden).map(active).filter(agent);
  const selected = agent(focused) ? focused : !sheets.length && visible.length === 1 ? visible[0] : undefined;
  if (selected) return { serverId: route.serverId, workspaceId: workspace.id, agentId: selected.target.agentId };
}

async function loadModules(web: any, signal: AbortSignal): Promise<NativeFileModules> {
  if (typeof web.__r !== 'function') throw Error('Native file context is unavailable');
  const sourceUrl = nativeFileEntryUrl(web.document.scripts, web.location.href);
  const response = await web.fetch(sourceUrl, { signal, credentials: 'same-origin', redirect: 'error', cache: 'force-cache' });
  if (!response.ok) throw Error('Native file context is unavailable');
  const reader = response.body?.getReader();
  if (!reader) throw Error('Native file context is unavailable');
  const decoder = new TextDecoder(); let source = '', bytes = 0;
  try { while (true) { const next = await reader.read(); if (next.done) break; bytes += next.value.byteLength; if (bytes > 48 * 1024 * 1024) throw Error('Native file context is unavailable'); source += decoder.decode(next.value, { stream: true }); } source += decoder.decode(); }
  finally { await reader.cancel().catch(() => {}); }
  const ids = nativeFileModuleIds(source), get = (name: keyof ModuleIds) => web.__r(ids[name]);
  const modules: NativeFileModules = { layouts: get('layout').useWorkspaceLayoutStore, sessions: get('sessions').useSessionStore,
    route: get('route').parseHostWorkspaceRouteFromPathname, workspaceKey: get('identity').resolveWorkspaceMapKeyByIdentity,
    persistenceKey: get('keys').buildWorkspaceTabPersistenceKey };
  if (![modules.layouts, modules.sessions].every(store => typeof store?.getState === 'function' && typeof store?.subscribe === 'function') || ![modules.route, modules.workspaceKey, modules.persistenceKey].every(fn => typeof fn === 'function')) throw Error('Native file context is unavailable');
  return modules;
}

let references = 0, stop: (() => void) | undefined;
export function observeNativeFiles(web: any = globalThis): () => void {
  if (!web.document || !web.location) return () => {};
  references++;
  if (!stop) {
    const controller = new AbortController(), releases: (() => void)[] = [];
    let disposed = false, queued = false, settling: ReturnType<typeof setTimeout> | undefined;
    const timeout = setTimeout(() => controller.abort(), 15000);
    stop = () => { disposed = true; controller.abort(); clearTimeout(timeout); clearTimeout(settling); releases.forEach(release => release()); nativeFileSelections.clear(); nativeFileSelections.setAvailability('pending'); visibleConversation.set(undefined); stop = undefined; };
    void loadModules(web, controller.signal).then(modules => {
      if (disposed) return;
      clearTimeout(timeout);
      nativeFileSelections.setAvailability('ready');
      const read = () => {
        if (disposed) return;
        try {
          const context = readNativeFileContext(modules, web.location.pathname); if (context) nativeFileSelections.observe(context); else nativeFileSelections.clear();
          visibleConversation.set(readNativeConversationContext(modules, web.location.pathname));
        } catch { nativeFileSelections.clear(); visibleConversation.set(undefined); }
      };
      const schedule = () => { if (queued || disposed) return; queued = true; web.requestAnimationFrame(() => { queued = false; read(); }); };
      const interaction = () => { schedule(); clearTimeout(settling); settling = setTimeout(read, 100); };
      releases.push(modules.layouts.subscribe(() => { read(); schedule(); }), modules.sessions.subscribe(schedule));
      for (const [target, event] of [[web, 'popstate'], [web, 'focus'], [web.document, 'pointerup'], [web.document, 'visibilitychange']] as const) {
        target.addEventListener(event, interaction, { passive: true }); releases.push(() => target.removeEventListener(event, interaction));
      }
      read();
    }).catch(() => { if (!disposed) { clearTimeout(timeout); nativeFileSelections.clear(); visibleConversation.set(undefined); nativeFileSelections.setAvailability('unavailable'); console.info('[workbench] Native file selection is unavailable on this client'); } });
  }
  let released = false;
  return () => { if (!released) { released = true; if (--references === 0) stop?.(); } };
}
