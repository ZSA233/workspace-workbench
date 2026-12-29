import type { DirectoryPage, FileEntry, FileChange } from '../shared/files.ts';
import { readPreference, writePreference, removePreference } from './files-platform.ts';
import type { FilesCall } from './files-store.ts';
import { FilesDecorationsState } from './files-decorations-store.ts';

export type TreeRow = { key: string; path: string; depth: number; entry?: FileEntry; expanded?: boolean; more?: boolean; loading?: boolean };
type DirectoryView = { root: string; filter: string; expanded: Set<string>; filterBrowsed: Set<string>; selected: Set<string>; scroll: number };
const parent = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
export class FilesTreeState {
  pages = new Map<string, DirectoryPage>();
  expanded = new Set<string>(['']);
  selected = new Set<string>();
  nativeSelection = false;
  scroll = 0;
  private rowHeight?: number;
  root = '';
  filter = '';
  private filterBrowsed = new Set<string>();
  navigationRevision = 0;
  private history: DirectoryView[] = [];
  get canGoBack() { return this.history.length > 0; }
  get backFilter() { return this.history.at(-1)?.filter || ''; }
  instance = '';
  baseDirectory?: string;
  error = '';
  refreshing = new Set<string>();
  private flights = new Map<string, Promise<void>>();
  private listeners = new Set<() => void>();
  private revision = 0;
  structureRevision = 0;
  foreground = true;
  sortedListing = false;
  interacting = false;
  private sortReady = new Set<string>();
  canReorder() { return this.scroll <= 1 && !this.selected.size && !this.interacting; }
  async applySorted(rpc:FilesCall){if(!this.foreground||!this.canReorder())return;for(const path of [...this.sortReady]){if(!this.canReorder())break;this.sortReady.delete(path);await this.load(path,rpc);}}
  private epoch = 0;
  private directoryEpochs = new Map<string, number>();
  private dirty = new Set<string>();
  private changesFlight?: Promise<void>;
  private receivedChanges = 0;
  readonly key: string;
  readonly workspaceId: string;
  readonly decorations: FilesDecorationsState;
  constructor(key: string, workspaceId: string) {
    this.key = key; this.workspaceId = workspaceId;
    this.decorations = new FilesDecorationsState(workspaceId, () => this.instance, () => this.emit('view'));
    const saved = readPreference(key);
    if (!saved) return;
    this.baseDirectory = saved.baseDirectory;
    this.root = typeof saved.root === 'string' ? saved.root : '';
    this.filter = typeof saved.filter === 'string' ? saved.filter : '';
    this.filterBrowsed = new Set(this.filter ? saved.filterBrowsed || [] : []);
    this.expanded = new Set([this.root, ...(saved.expanded || [])]);
    this.selected = new Set(saved.selected || []);
    this.scroll = Number.isFinite(saved.scroll) ? Math.max(0, saved.scroll) : 0;
    if (Number.isFinite(saved.rowHeight) && saved.rowHeight >= 1) this.rowHeight = saved.rowHeight;
    this.instance = saved.instance || '';
  }

  // Pixel offsets alone drift when the row density or system text size
  // changes. Keep the first visible row and the fraction scrolled into it.
  setRowHeight(height: number, dense: boolean) {
    if (this.rowHeight === height) return;
    // Preferences written before this field used 24/40px minimums.
    const previous = this.rowHeight ?? Math.max(height, dense ? 24 : 40);
    this.rowHeight = height;
    if (previous === height) return;
    this.scroll = this.scroll / previous * height;
    for (const view of this.history) view.scroll = view.scroll / previous * height;
  }
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  snapshot = () => this.revision;
  emit(kind: 'structure' | 'view' = 'structure') { if(kind==='structure')this.structureRevision++; this.revision++; this.listeners.forEach(fn => fn()); }
  save() {
    writePreference(this.key, {
      baseDirectory: this.baseDirectory,
      instance: this.instance,
      root: this.root,
      filter: this.filter,
      filterBrowsed: [...this.filterBrowsed],
      expanded: [...this.expanded],
      selected: this.nativeSelection ? [] : [...this.selected],
      scroll: this.scroll,
      rowHeight: this.rowHeight,
    });
  }
  clear() { this.nativeSelection = false; this.epoch++; this.history = []; this.root = ''; this.filter = ''; this.filterBrowsed.clear(); this.navigationRevision++; this.sortReady.clear(); this.directoryEpochs.clear(); this.dirty.clear(); this.flights.clear(); this.refreshing.clear(); this.changesFlight = undefined; this.decorations.clear(); this.pages.clear(); this.expanded = new Set(['']); this.selected.clear(); this.scroll = 0; this.instance = ''; removePreference(this.key); this.emit(); }
  setBaseDirectory(directory: string | undefined) {
    if (directory === undefined || this.baseDirectory === directory) return;
    this.clear(); this.baseDirectory = directory; this.save();
  }
  setFilter(filter: string) {
    if (this.filter === filter) return;
    this.filter = filter; this.filterBrowsed.clear(); this.scroll = 0; this.navigationRevision++;
    this.save(); this.emit('view');
  }
  enter(path: string, rpc: FilesCall) {
    if (path === this.root && !this.filter) return;
    this.history.push({ root: this.root, filter: this.filter, expanded: new Set(this.expanded), filterBrowsed: new Set(this.filterBrowsed), selected: new Set(this.selected), scroll: this.scroll });
    if (this.history.length > 32) this.history.shift();
    // Directory browsing keeps Workspace-relative identities. Only the visible
    // root changes; cached pages and in-flight transfers keep their destinations.
    this.root = path; this.filter = ''; this.filterBrowsed = new Set(); this.expanded = new Set([path]); this.selected = new Set(); this.scroll = 0; this.navigationRevision++;
    this.save(); this.emit('view');
    void this.load(path, rpc, false, false, true);
  }
  back(rpc: FilesCall) {
    const view = this.history.pop();
    if (!view) return;
    this.root = view.root; this.filter = view.filter; this.filterBrowsed = view.filterBrowsed; this.expanded = view.expanded; this.selected = view.selected; this.scroll = view.scroll; this.navigationRevision++;
    this.save(); this.emit('view');
    if (!this.pages.has(this.root)) void this.load(this.root, rpc);
  }
  async reveal(path: string, rpc: FilesCall, current: () => boolean): Promise<boolean> {
    const directory = parent(path);
    if (!current()) return false;
    this.enter(directory, rpc);
    await this.load(directory, rpc);
    // Bound foreground pagination. The native selection remains downloadable
    // even when its directory is too large to reveal immediately.
    for (let page = 0; page < 8 && current(); page++) {
      const listing = this.pages.get(directory);
      if (listing?.entries.some(entry => entry.path === path)) {
        if (!current()) return false;
        this.selected = new Set([path]); this.save(); this.emit('view'); return true;
      }
      if (!listing?.cursor) break;
      await this.load(directory, rpc, true);
    }
    return false;
  }
  toggle(path: string, rpc: FilesCall, expanded = this.filter ? !!this.rows().find(row => !row.more && row.path === path)?.expanded : this.expanded.has(path)) {
    if (this.filter && path !== this.root) this.filterBrowsed.add(path);
    if (expanded) {
      this.expanded.delete(path);
      // Keep the collapsed search-context row so it can be opened again, even
      // when its own name does not match the query. Forget deeper browsing.
      for (const opened of this.filterBrowsed) if (opened !== path && (opened.startsWith(path + '/') || !path)) this.filterBrowsed.delete(opened);
    } else {
      this.expanded.add(path);
      void this.load(path, rpc, false, false, true);
    }
    this.save(); this.emit();
  }
  async load(path: string, rpc: FilesCall, more = false, fresh = false, reopened = false): Promise<void> {
    const epoch = this.epoch;
    if (this.flights.has(path)) {
      const pending = this.flights.get(path)!;
      if (!fresh) return pending;
      await pending;
      if (epoch !== this.epoch) return;
      return this.load(path, rpc, more, fresh, reopened);
    }
    const directoryEpoch = this.directoryEpochs.get(path) || 0;
    const first = !this.pages.has(path);
    this.refreshing.add(path); if (first) this.emit('view');
    let changed = first;
    const flight = (async () => {
      try {
        const old = this.pages.get(path), request = { action: 'list', workspaceId: this.workspaceId, ...(this.instance ? { instance: this.instance } : {}), path, limit: 200, ...(this.sortedListing ? {listingProtocol:2, ...(old?.order==='sorted' || !reopened && !this.canReorder() && old?.order?{order:old!.order}:{})}:{}), ...(fresh ? { fresh: true } : {}) };
        const current = () => epoch === this.epoch && directoryEpoch === (this.directoryEpochs.get(path) || 0);
        const readPage = async (cursor?: string): Promise<DirectoryPage> => {
          const input = { ...request, ...(cursor ? { cursor } : {}) };
          const page = await rpc(input);
          // A stale-while-revalidate reply is otherwise the last read after a
          // foreground event. Join that producer once, keeping existing rows.
          if (!fresh && (page.cache?.refreshing || page.refreshing) && current() && this.foreground &&
              (!this.instance || this.instance === page.instance)) {
            return rpc({ ...input, fresh: true });
          }
          return page;
        };
        let page = await readPage(more ? old?.cursor : undefined);
        if(more && old?.snapshotId && page.snapshotId!==old.snapshotId)throw Object.assign(new Error('Directory changed'),{code:'file_listing_changed'});
        if (!more && old && old.entries.length > 200) {
          let collected = page.entries;
          while (current() && page.cursor && collected.length < old.entries.length) { page = await readPage(page.cursor); collected = [...collected, ...page.entries]; }
          page = { ...page, entries: collected };
        }
        if (!current()) return;
        if (this.instance && this.instance !== page.instance) { this.clear(); return; }
        this.instance = page.instance;
        if(old?.order==='native' && page.order==='sorted' && !reopened && !this.canReorder()){this.sortReady.add(path);return;}
        if(page.order==='native' && page.sortState==='ready')this.sortReady.add(path);else this.sortReady.delete(path);

        // Replace only when a complete page arrived. A failed refresh retains every visible row.
        const known = new Set(old?.entries.map(e=>e.path));
        let entries = more && old ? [...old.entries, ...page.entries.filter(e => !known.has(e.path))] : page.entries;
        const same = !!old && JSON.stringify(old.entries)===JSON.stringify(entries);
        if(same)entries=old.entries;
        changed ||= !same || Boolean(old?.cursor)!==Boolean(page.cursor) || !!this.error;
        this.pages.set(path, { ...page, entries }); this.error = ''; if(changed)this.save();
      } catch (e) {
        if (epoch !== this.epoch) return;
        const code = (e as any)?.code;
        if(code==='file_listing_changed'){this.dirty.add(path);return;}
        if (code === 'workspace_instance_changed') this.clear();
        const message = e instanceof Error ? e.message : String(e);changed ||= this.error!==message;this.error=message;
      }
    })().finally(() => { if (this.flights.get(path) === flight) { this.flights.delete(path); this.refreshing.delete(path); if(changed)this.emit(); if(more && this.dirty.has(path) && this.foreground)void this.refreshChanges(rpc); } });
    this.flights.set(path, flight); return flight;
  }
  changed(change: FileChange, rpc: FilesCall) {
    if (change.workspaceId !== this.workspaceId || change.instance !== this.instance) return;
    const removed = (path: string) => change.removed?.some(value => path === value || path.startsWith(value + '/'));
    if (change.removed?.length) {
      this.history = this.history.filter(view => !removed(view.root));
      for (const view of this.history) {
        for (const path of view.expanded) if (removed(path)) view.expanded.delete(path);
        for (const path of view.filterBrowsed) if (removed(path)) view.filterBrowsed.delete(path);
        for (const path of view.selected) if (removed(path)) view.selected.delete(path);
      }
      if (removed(this.root)) {
        while (this.root && removed(this.root)) this.root = parent(this.root);
        this.expanded.add(this.root); this.selected.clear(); this.filter = ''; this.filterBrowsed.clear(); this.scroll = 0; this.navigationRevision++;
      }
      for (const path of new Set([...this.pages.keys(), ...this.flights.keys(), ...this.expanded])) if (removed(path)) {
        this.pages.delete(path); this.expanded.delete(path); this.dirty.delete(path);
        this.directoryEpochs.set(path, (this.directoryEpochs.get(path) || 0) + 1);
      }
      for (const page of this.pages.values()) page.entries = page.entries.filter(entry => !removed(entry.path));
      for (const path of this.selected) if (removed(path)) this.selected.delete(path);
      for (const path of this.filterBrowsed) if (removed(path)) this.filterBrowsed.delete(path);
      for (const path of this.decorations.entries.keys()) if (removed(path)) this.decorations.entries.delete(path);
    }
    for (const path of change.paths) {
      const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      for (const directory of [parent, path]) if (this.pages.has(directory)) {
        this.directoryEpochs.set(directory, (this.directoryEpochs.get(directory) || 0) + 1);
        this.dirty.add(directory);
      }
    }
    this.receivedChanges++;
    this.save(); this.emit();
    if (this.foreground && this.listeners.size) void this.refreshChanges(rpc);
  }
  private refreshChanges(rpc: FilesCall): Promise<void> {
    if (this.changesFlight) return this.changesFlight;
    const epoch = this.epoch;
    let processed = this.receivedChanges;
    const flight = (async () => {
      // Merge completions from a batch; progress updates never reach this path.
      await new Promise(resolve => setTimeout(resolve, 40));
      let passes=0;
      while (epoch === this.epoch && this.dirty.size && passes++<2) {
        processed = this.receivedChanges;
        const paths = [...this.dirty]; this.dirty.clear();
        for (const path of paths) await this.load(path, rpc, false, true);
      }
      if (epoch === this.epoch) await this.decorations.refresh([...this.decorations.entries.keys()], rpc, true);
    })().finally(() => {
      if (this.changesFlight !== flight) return;
      this.changesFlight = undefined;
      // A second operation can finish while Git decorations are being read.
      // Only confirmed changes can schedule a new batch, never a read error.
      if (processed !== this.receivedChanges && this.dirty.size && this.foreground && this.listeners.size)
        void this.refreshChanges(rpc);
    });
    this.changesFlight = flight; return flight;
  }
  async validate(rpc: FilesCall) {
    if (this.dirty.size) await this.refreshChanges(rpc);
    if (!this.instance || !this.pages.has(this.root)) return this.load(this.root, rpc);
    const paths = [...this.expanded].filter(p => this.pages.has(p)).slice(0, 200);
    try {
      const result = await rpc({ action: 'versions', workspaceId: this.workspaceId, instance: this.instance, paths, ...(this.sortedListing?{listingProtocol:2}:{}) });
      // Limit concurrent refreshes; large directory expansions must not flood the authenticated bridge.
      for (const path of paths) { if(result.orders?.[path]==='ready' && this.pages.get(path)?.order==='native')this.sortReady.add(path);if(result.versions[path]!==this.pages.get(path)?.version || this.sortReady.has(path) && this.canReorder())await this.load(path,rpc); }
    } catch (e) { if ((e as any)?.code === 'workspace_instance_changed') this.clear(); this.error = e instanceof Error ? e.message : String(e); this.emit(); }
  }
  rows(filter = this.filter) {
    const opened = filter === this.filter ? this.filterBrowsed : new Set<string>();
    filter = filter.toLocaleLowerCase();
    const retained = new Set([this.root]), parents = new Set<string>();
    if (filter) {
      const retain = (path: string) => {
        while (path !== this.root && !retained.has(path)) {
          retained.add(path); path = parent(path); parents.add(path);
        }
      };
      // Inspect only the already expanded/loaded branches. Revealing one folder
      // admits its direct children, without recursively opening unrelated pages.
      const scan = (path: string) => {
        for (const entry of this.pages.get(path)?.entries || []) {
          if (entry.name.toLocaleLowerCase().includes(filter)) retain(entry.path);
          if (entry.kind === 'directory' && this.expanded.has(entry.path)) scan(entry.path);
        }
      };
      if (this.expanded.has(this.root)) scan(this.root);
      for (const path of opened) retain(path);
    }
    const isExpanded = (path: string) => this.expanded.has(path) && (!filter || path === this.root || opened.has(path) || parents.has(path));
    const result: TreeRow[] = [{ key: 'root', path: this.root, depth: 0, expanded: isExpanded(this.root) }];
    const visit = (path: string, depth: number) => {
      const page = this.pages.get(path);
      for (const entry of page?.entries || []) {
        if (filter && !retained.has(entry.path) && !opened.has(path)) continue;
        const expanded = entry.kind === 'directory' ? isExpanded(entry.path) : undefined;
        result.push({ key: entry.path, path: entry.path, depth, entry, expanded });
        if (expanded) visit(entry.path, depth + 1);
      }
      if (page?.cursor) result.push({ key: path + '/:more', path, depth, more: true });
    };
    if (this.expanded.has(this.root)) visit(this.root, 1);
    return result;
  }
}
const states = new Map<string, FilesTreeState>();
export function filesTreesChanged(scope: string, changes: FileChange[], rpc: FilesCall) {
  for (const [key, state] of states) if (key.startsWith(scope + ':files-tree:')) for (const change of changes) state.changed(change, rpc);
}
export function filesTreeState(scope: string, workspaceId: string, baseDirectory?: string) {
  const key = scope + ':files-tree:' + workspaceId;
  const keys: string[] = readPreference(scope + ':files-tree-keys') || [];
  if (!keys.includes(workspaceId)) writePreference(scope + ':files-tree-keys', [...keys, workspaceId]);
  let state = states.get(key); if (!state) { state = new FilesTreeState(key, workspaceId); states.set(key, state); }
  state.setBaseDirectory(baseDirectory);
  states.delete(key); states.set(key, state);
  if (states.size > 128) states.delete(states.keys().next().value!);
  return state;
}
export function reconcileFilesTrees(scope: string, workspaces: { id: string; state?: string }[]) {
  if (workspaces.some(w => w.state === 'record_invalid')) return;
  const active = new Set(workspaces.filter(w => w.state !== 'removed').map(w => w.id));
  const keys: string[] = readPreference(scope + ':files-tree-keys') || [];
  for (const id of keys) if (!active.has(id)) removePreference(scope + ':files-tree:' + id);
  writePreference(scope + ':files-tree-keys', keys.filter(id => active.has(id)));
  for (const [key, state] of states) if (key.startsWith(scope + ':files-tree:') && !active.has(state.workspaceId)) { state.clear(); states.delete(key); }
}
