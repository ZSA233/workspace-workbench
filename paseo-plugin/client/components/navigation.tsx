import { createdInSession, workspaceCreator, workspaceCreators } from '../../shared/workspace-creator';
import {
type PluginAgentPanelProps,
type PluginWorkspacePanelProps
} from "@getpaseo/plugin/client";
import { useEffect,useState,useRef,useLayoutEffect,useMemo,type ReactNode } from "react";
import { ActivityIndicator,BackHandler,Platform,Pressable,Text,View, type ViewToken } from "react-native";
import type { WorkspaceActivityScan } from "../../shared/workspace-activity";
import { formatCopyFrom } from "../../shared/copy";
import { FlatList,Icon,ScrollView,TextInput } from "../native-components";

import { readWorkspaceLineage } from '../../shared/workspace-lineage';
import { workspaceForest, workspaceTreeRows, workspaceListRows, workspaceIndent, type WorkspaceTreeRow } from '../workspace-tree';
import type { CacheListResult } from '../../shared/cache-management';
import { workspaceInstanceKey } from '../../shared/workspace-lineage';
import { cacheRelationship, cacheUsageText } from '../cache-presentation';
import { anchoredOffset } from '../graph/continuity';
import { batchEligible, type BatchAction } from '../workspace-batch';
import { useWorkbenchCopy, useWorkbenchLocale } from "../i18n";
import {
countWorkspaceFilter,
formatCompactRelativeAge,
matchesWorkspaceSearch,
type WorkspaceFilter,
type WorkspaceSummary,
} from "../model";
import { observerAccent, workbenchTones } from "../theme";
import { focusIndex } from "../navigation-keys";
import { InlineRefresh,LayoutMenuItem,isMainWorkspace,makeStyles,repositoryCountLabel,workspaceDisplayName,workspaceMeta } from "./ui";

type PanelProps = PluginWorkspacePanelProps | PluginAgentPanelProps;


const WORKSPACE_OPTION_HEIGHT = 42;




export function PanelHeader({
  onOpenLayoutMenu,
  theme,
  styles,
}: {
  onOpenLayoutMenu: () => void;
  theme: PanelProps["theme"];
  styles: ReturnType<typeof makeStyles>;
}) {
  const localizedCopy = useWorkbenchCopy();
  return (
    <View style={styles.panelHeader}>
      <View style={styles.panelTitleGroup}>
        <View style={styles.pluginIcon}><Icon name="GitBranch" size={14} color={observerAccent(theme)} /></View>
        <Text style={styles.panelTitle}>{localizedCopy.text_6cea90adcf}</Text>
      </View>
      <View style={styles.panelHeaderActions}>
        <Text style={styles.readOnlyText}>{localizedCopy.readOnlyObservation}</Text>
        <Pressable
          accessibilityLabel={localizedCopy.text_1744b62533}
          accessibilityRole="button"
          onLongPress={onOpenLayoutMenu}
          onPress={onOpenLayoutMenu}
          style={styles.layoutMenuButton}
        >
          <Icon name="Ellipsis" size={18} color={theme.colors.foregroundMuted}/>
        </Pressable>
      </View>
    </View>
  );
}

export function LayoutMenu({
  open,
  onClose,
  onCollapseAll,
  onExpandAll,
  onReset,
  onCreate,
  onSwitchProject,
  onOpenStorage,
  onOpenFileDirectories,
  fullActivity,
  onOpenModelSettings,
  onOpenWorkflowSettings,
  onOpenWorkspaceUsage,
  onOpenIntegration,
  onOpenRuntimeSettings,
  runtimeNotice,
  selectedWorkspace,
  sourceAvailable,
  onOpenCreator,
  onAddRepositories,
  onSelectMainRepositories,
  onSelectLinkedWorkspaces,
  theme,
  styles,
}: {
  open: boolean;
  onClose: () => void;
  onCollapseAll: () => void;
  onExpandAll: () => void;
  onReset: () => void;
  onCreate?: () => void;
  onSwitchProject?: () => void;
  onOpenStorage?: () => void;
  onOpenFileDirectories?: () => void;
  fullActivity?: { scan: WorkspaceActivityScan | null; busy: boolean; start(): void; cancel(): void };
  onOpenModelSettings?:()=>void;
  onOpenWorkflowSettings?:()=>void;
  onOpenWorkspaceUsage?:()=>void;
  onOpenIntegration?:()=>void;
  onOpenRuntimeSettings?: () => void;
  runtimeNotice?: ReactNode;
  selectedWorkspace?: WorkspaceSummary;
  sourceAvailable?: boolean;
  onOpenCreator?: (agentId: string) => void;
  onAddRepositories?: () => void;
  onSelectMainRepositories?: () => void;
  onSelectLinkedWorkspaces?: () => void;
  theme: PanelProps["theme"];
  styles: ReturnType<typeof makeStyles>;
}) {
  const localizedCopy = useWorkbenchCopy();
  const zh = useWorkbenchLocale() === 'zh-CN';
  const [showInfo,setShowInfo]=useState(false);
  useEffect(()=>{if(!open)setShowInfo(false);},[open,selectedWorkspace?.instanceKey]);
  const lineage=readWorkspaceLineage(selectedWorkspace?.lineage);
  const dates=selectedWorkspace?[
    [localizedCopy.workspaceCreatedAt,selectedWorkspace.createdAt],
    [localizedCopy.workspaceRecordUpdatedAt,selectedWorkspace.updatedAt],
    [localizedCopy.workspaceLatestCommitAt,selectedWorkspace.latestCommitAt],
    [localizedCopy.workspaceCommitObservedAt,selectedWorkspace.latestCommitObservedAt],
  ]:[];
  type Command = [icon:string,label:string,action:(()=>void)|undefined];
  const commands=(items:Command[])=>items.map(([icon,label,action])=>action?
    <LayoutMenuItem key={label} icon={icon} label={label} onPress={action} styles={styles}/>:null);
  const workspace:Command[]=[
    ['Plus',localizedCopy.text_1623afda9e,onCreate],
    ['FolderOpen',localizedCopy.switchProject,onSwitchProject],
    ['Archive',localizedCopy.mainSelectRepositories,onSelectMainRepositories],
    ['Archive',localizedCopy.addRepositoriesMenu,onAddRepositories],
    ['GitBranch',localizedCopy.linkedSelectWorkspaces,onSelectLinkedWorkspaces],
    ['FileText','工作区用途',onOpenWorkspaceUsage],
    ['GitCompare','合并与来源记录（实验）',onOpenIntegration],
  ];
  const settings:Command[]=[
    ['Package',zh?'模型设置':'Model settings',onOpenModelSettings],
    ['FolderTree',zh?'开发流程设置':'Workflow settings',onOpenWorkflowSettings],
    ['Database',localizedCopy.storageMenu,onOpenStorage],
    ['Folder',zh?'文件目录设置':'File directory settings',onOpenFileDirectories],
    ['Play',localizedCopy.runtimeSettingsMenu,onOpenRuntimeSettings],
  ];
  const hasWorkspace=!!selectedWorkspace||!!fullActivity||workspace.some(([, ,action])=>action);
  const hasSettings=!!runtimeNotice||settings.some(([, ,action])=>action);
  return <AnchoredMenu commands open={open} onClose={onClose} theme={theme} width={hasWorkspace||hasSettings?266:196}>
    <ScrollView style={{maxHeight:560,flexShrink:1}} keyboardShouldPersistTaps="handled">
      {commands(workspace)}
      {fullActivity?<View>
        {fullActivity.scan?.state==='running'?<>
          <Text style={[styles.layoutMenuHint,{paddingHorizontal:10}]}>{formatCopyFrom(localizedCopy,'workspaceActivityProgress',[fullActivity.scan.completed,fullActivity.scan.total])}</Text>
          <LayoutMenuItem icon="CircleX" label={localizedCopy.workspaceActivityCancel} onPress={fullActivity.cancel} disabled={fullActivity.busy} styles={styles}/>
        </>:<LayoutMenuItem icon="History" label={localizedCopy.workspaceActivityFull} onPress={fullActivity.start} disabled={fullActivity.busy} styles={styles}/>}
        {fullActivity.scan?.state==='complete'&&fullActivity.scan.errors>0?
          <Text style={[styles.layoutMenuHint,{paddingHorizontal:10}]}>{formatCopyFrom(localizedCopy,'workspaceActivityFailures',[fullActivity.scan.errors])}</Text>:null}
      </View>:null}
      {selectedWorkspace?.creator&&onOpenCreator?<LayoutMenuItem icon="MessageSquare" label={localizedCopy.openCreatorSession}
        onPress={()=>onOpenCreator(selectedWorkspace.creator!.agentId)} styles={styles}/>:null}
      {selectedWorkspace?<LayoutMenuItem icon="Info" label={zh?'工作区信息':'Workspace info'}
        expanded={showInfo} onPress={()=>setShowInfo(!showInfo)} styles={styles}/>:null}
      {selectedWorkspace&&showInfo?<View style={{paddingHorizontal:11,paddingVertical:6,gap:3}}>
        <Text selectable style={[styles.layoutMenuItemText,{fontWeight:'600'}]}>{workspaceDisplayName(selectedWorkspace,localizedCopy)}</Text>
        {selectedWorkspace.creator?<Text selectable style={styles.layoutMenuHint}>{localizedCopy.creatorSession} · {selectedWorkspace.creator.name||selectedWorkspace.creator.agentId}</Text>:null}
        {lineage?.parent?<Text selectable style={styles.layoutMenuHint}>{localizedCopy.sourceLabel} · {lineage.parent.displayName}</Text>:null}
        {dates.map(([label,value])=>value&&Number.isFinite(Date.parse(value))?<View key={label} style={{flexDirection:'row',justifyContent:'space-between',flexWrap:'wrap'}}>
          <Text style={styles.layoutMenuHint}>{label}</Text><Text selectable style={styles.layoutMenuHint}>{new Date(value).toLocaleString()}</Text>
        </View>:null)}
      </View>:null}
      {sourceAvailable===false?<Text style={[styles.layoutMenuHint,{paddingHorizontal:11}]}>{localizedCopy.sourceRemoved}</Text>:null}
      {hasWorkspace?<View style={styles.layoutMenuDivider}/>:null}
      {commands(settings)}
      {runtimeNotice}
      {hasSettings?<View style={styles.layoutMenuDivider}/>:null}
      {commands([
        ['ChevronsUp',localizedCopy.text_5f6a1bf190,onCollapseAll],
        ['ChevronsDown',localizedCopy.text_66c98ab6d8,onExpandAll],
        ['RotateCcw',localizedCopy.text_e003f209ca,onReset],
      ])}
    </ScrollView>
  </AnchoredMenu>;
}

export function AnchoredMenu({ open, onClose, theme, children, width = 190, commands = false }: {
  open: boolean;
  onClose(): void;
  theme: PanelProps["theme"];
  children: ReactNode;
  width?: number;
  commands?: boolean;
}) {
  const localizedCopy = useWorkbenchCopy();
  const close = useRef(onClose);
  close.current = onClose;
  const root = useRef<View>(null);
  useLayoutEffect(() => {
    if (!open) return;
    if (Platform.OS !== 'web') {
      const subscription = BackHandler?.addEventListener?.('hardwareBackPress', () => { close.current(); return true; });
      return () => subscription?.remove();
    }
    const el = root.current as any;
    const doc = el?.ownerDocument;
    if (!doc) return;
    const previous = doc.activeElement;
    const enabled = () => [...el.querySelectorAll('[role="button"]:not([aria-disabled="true"])')]
      .filter(item => item.tabIndex >= 0 && item.getClientRects().length);

    // Only the command list owns arrows. Storage and runtime popovers can
    // contain editable text, whose cursor and selection must stay native.
    if (commands) enabled()[0]?.focus({ preventScroll: true });
    const keydown = (event: any) => {
      if (event.defaultPrevented || event.isComposing) return;
      const inside = el.contains(doc.activeElement);
      if (!inside && doc.activeElement !== previous && doc.activeElement !== doc.body) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close.current();
        return;
      }
      if (!commands || !inside || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName)) return;
      const items = enabled();
      const next = focusIndex(event, items.indexOf(doc.activeElement), items.length, 'vertical');
      if (next === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      items[next].focus();
    };
    doc.addEventListener('keydown', keydown, true);
    return () => {
      doc.removeEventListener('keydown', keydown, true);
      if (commands && previous?.isConnected && (el.contains(doc.activeElement) || doc.activeElement === doc.body)) {
        previous.focus?.({ preventScroll: true });
      }
    };
  }, [open, commands]);
  if (!open) return null;
  const tones = workbenchTones(theme.colors);
  return (
    <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 100, elevation: 20 }}>
      <Pressable accessibilityLabel={localizedCopy.text_4d0b4688c7} onPress={onClose} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
      <View ref={root} accessibilityRole="menu" style={{
        position: "absolute", top: 40, right: 10, width, maxWidth: '94%', maxHeight: '88%',
        padding: 6, borderRadius: 9, backgroundColor: theme.colors.surface1, borderColor: tones.line, borderWidth: 1,
        ...(Platform.OS === 'web' ? { boxShadow: '0 6px 20px rgba(0, 0, 0, 0.18)' } : {}),
      }}>
        {children}
      </View>
    </View>
  );
}

export function WorkspaceSelector({
  workspaces,
  historyWorkspaces,
  visibleWorkspaces,
  orphanCandidates,
  selectedWorkspace,
  selectedWorkspaceId,
  filter,
  open,
  loading,
  ready = true,
  refreshing,
  failure,
  onRetry,
  retrying = false,
  onOpen,
  onFilter,
  onSelect,
  onOpenOrphan,
  onRemoveWorkspace,
  onRestoreWorkspace,
  onPermanentDeleteWorkspace,
  onInspectWorkspace,
  lifecycleBusyWorkspaceIds,
  onBatch, batchBusy = false, batchAvailable = false, onBatchResults,
  onOpenLayoutMenu,
  layoutMenuOpen,
  latestCommitProgress,
  onVisibleWorkspaces,
  onScrollActivity,
  statusControl,
  viewMode = 'list', onViewMode, cacheInventory,
  theme,
  styles,
}: {
  workspaces: WorkspaceSummary[];
  historyWorkspaces: WorkspaceSummary[];
  visibleWorkspaces: WorkspaceSummary[];
  orphanCandidates?: Array<{ id: string; name: string; repositoryCount: number; resume?: boolean }>;
  selectedWorkspace?: WorkspaceSummary;
  selectedWorkspaceId: string;
  filter: WorkspaceFilter;
  open: boolean;
  loading: boolean;
  ready?: boolean;
  refreshing: boolean;
  failure: string | null;
  onRetry?: () => void;
  retrying?: boolean;
  onOpen: () => void;
  onFilter: (filter: WorkspaceFilter) => void;
  onSelect: (id: string) => void;
  onOpenOrphan?: (id: string) => void;
  onRemoveWorkspace?: (workspace: WorkspaceSummary) => void;
  onRestoreWorkspace?: (workspace: WorkspaceSummary) => void;
  onPermanentDeleteWorkspace?: (workspace: WorkspaceSummary) => void;
  onInspectWorkspace?: (workspace: WorkspaceSummary) => void;
  lifecycleBusyWorkspaceIds?: readonly string[];
  onBatch?: (targets: WorkspaceSummary[], action: BatchAction) => void;
  batchBusy?: boolean; batchAvailable?: boolean; onBatchResults?: () => void;
  onOpenLayoutMenu?: () => void;
  layoutMenuOpen?: boolean;
  latestCommitProgress?: { completed: number; total: number } | null;
  onVisibleWorkspaces?: (ids: string[]) => void;
  onScrollActivity?: () => void;
  statusControl?: ReactNode;
  viewMode?: 'list' | 'tree'; onViewMode?: (view: 'list' | 'tree') => void; cacheInventory?: CacheListResult;
  theme: PanelProps["theme"];
  styles: ReturnType<typeof makeStyles>;
}) {
  const localizedCopy = useWorkbenchCopy();
  const [search, setSearch] = useState("");
  const zh = useWorkbenchLocale() === 'zh-CN';
  const [creatorFilter, setCreatorFilter] = useState<string | null>(null);
  const [creatorPickerOpen, setCreatorPickerOpen] = useState(false);
  const creators = useMemo(() => workspaceCreators([...workspaces,...historyWorkspaces]),[workspaces,historyWorkspaces]);
  const creatorLabel = (id: string) => { const name = creators.find(creator => creator.agentId === id)?.name; return name ? `${name} · ${id.slice(0,8)}` : id.slice(0,8); };
  const selectedCreator = creatorFilter;
  const currentCreator = selectedWorkspace?.id === selectedWorkspaceId && !isMainWorkspace(selectedWorkspace)
    ? workspaceCreator(selectedWorkspace?.creator)?.agentId : undefined;
  const sameCreatorActive = Boolean(currentCreator && selectedCreator === currentCreator);
  const sameCreatorCount = creators.find(creator => creator.agentId === currentCreator)?.count || 0;
  const creatorOptions = creators;

  const [collapsedSources, setCollapsedSources] = useState<Set<string>>(new Set());
  const [batchMode, setBatchMode] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  useLayoutEffect(() => { setChecked(new Set()); }, [search, filter, batchMode, selectedCreator]);
  useEffect(() => { if (!open) { setBatchMode(false); setChecked(new Set()); setCreatorPickerOpen(false); } }, [open]);
  const listRef = useRef<import('react-native').FlatList<WorkspaceTreeRow>>(null);
  const scrollY = useRef(0);
  const visibleRows = useRef(onVisibleWorkspaces);
  visibleRows.current = onVisibleWorkspaces;
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 10 }).current;
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ViewToken<WorkspaceTreeRow>[] }) => {
    visibleRows.current?.(viewableItems.flatMap(({ item }) => item.node.workspace && item.node.match && item.node.workspace.state !== 'removed'
      ? [item.node.workspace.id] : []));
  }).current;
  const previousRows = useRef<string[]>([]);
  const previousScope = useRef('');
  useEffect(() => { if (!open) setSearch(""); }, [open]);
  const searchedWorkspaces = useMemo(() => visibleWorkspaces.filter((workspace) => matchesWorkspaceSearch(workspace, search) && (!selectedCreator || createdInSession(workspace, selectedCreator))), [visibleWorkspaces, search, selectedCreator]);
  const forest = useMemo(() => viewMode === 'tree' ? workspaceForest([...workspaces, ...historyWorkspaces], searchedWorkspaces) : [], [viewMode, workspaces, historyWorkspaces, searchedWorkspaces]);
  const treeRows = useMemo(() => viewMode === 'list' ? workspaceListRows(searchedWorkspaces) : workspaceTreeRows(forest, collapsedSources, Boolean(search.trim())), [viewMode, searchedWorkspaces, forest, collapsedSources, search]);
  const spaceByInstance = useMemo(() => new Map(cacheInventory?.workspaces.map(workspace => [workspace.instance, workspace]) || []), [cacheInventory?.workspaces]);
  const selectable = searchedWorkspaces.filter(workspace => batchEligible(workspace, filter === 'history' ? 'delete' : 'remove') && !lifecycleBusyWorkspaceIds?.includes(workspace.id));
  const selectedTargets = selectable.filter(workspace => checked.has(workspace.id));
  const selectedCount = searchedWorkspaces.filter(workspace => checked.has(workspace.id)).length;
  const toggleChecked = (id: string) => setChecked(prior => { const next = new Set(prior); next.has(id) ? next.delete(id) : next.add(id); return next; });
  const scope = `${viewMode}:${filter}:${search}:${selectedCreator || ""}`;
  const rowIdentity = JSON.stringify(treeRows.map(row => row.node.key));
  useLayoutEffect(() => {
    const ids: string[] = JSON.parse(rowIdentity), old = previousRows.current;
    if (previousScope.current === scope && old.length && open) {
      const offset = anchoredOffset(old, ids, scrollY.current, WORKSPACE_OPTION_HEIGHT);
      if (offset !== scrollY.current) { scrollY.current = offset; listRef.current?.scrollToOffset({ offset, animated: false }); }
    } else if (previousScope.current !== scope) { scrollY.current = 0; listRef.current?.scrollToOffset({ offset: 0, animated: false }); }
    previousRows.current = ids; previousScope.current = scope;
  }, [rowIdentity, scope, open]);
  const scopedWorkspaces = selectedCreator ? workspaces.filter(workspace => createdInSession(workspace, selectedCreator)) : workspaces;
  const scopedHistory = selectedCreator ? historyWorkspaces.filter(workspace => createdInSession(workspace, selectedCreator)) : historyWorkspaces;
  const scopedVisible = selectedCreator ? visibleWorkspaces.filter(workspace => createdInSession(workspace, selectedCreator)) : visibleWorkspaces;
  const attention = countWorkspaceFilter(scopedWorkspaces, "attention");
  const filters: { id: WorkspaceFilter; label: string; count: number }[] = [
    { id: "all", label: localizedCopy.text_778fc8f994, count: scopedWorkspaces.length },
    { id: "attention", label: localizedCopy.text_284b34e15f, count: attention },
    { id: "dirty", label: localizedCopy.workspaceStatusDirty, count: scopedWorkspaces.filter((workspace) => workspace.dirty).length },
    { id: "unpushed", label: localizedCopy.text_05162ec10a, count: scopedWorkspaces.filter((workspace) => workspace.unpushed).length },
    { id: "history", label: localizedCopy.text_be78b20585, count: scopedHistory.length },
  ];
  const workspaceTotal = filter === "history" ? scopedHistory.length : scopedWorkspaces.length;
  return (
    <View style={styles.selector}>
      <View testID="workbench-workspace-header" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Pressable testID="workbench-workspace-selector-toggle" accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={onOpen} style={[styles.selectorButton, { flex: 1 }]}>
        <View style={styles.selectorCopy}>
          <View style={styles.selectorValueRow}>
            <Text numberOfLines={1} style={styles.selectorValue}>{workspaceDisplayName(selectedWorkspace, localizedCopy)}</Text>
            <Icon name={open ? "ChevronUp" : "ChevronDown"} size={15} color={theme.colors.foregroundMuted} />
            <InlineRefresh visible={refreshing} theme={theme} styles={styles} />
          </View>
          {loading ? <Text numberOfLines={1} style={styles.selectorMeta}>{localizedCopy.text_80bf719ff7}</Text> : null}
          {!loading && !selectedWorkspace && failure ? <Text numberOfLines={2} style={styles.selectorFailure}>{failure}</Text> : null}
          {!loading && selectedWorkspace && workspaceMeta(selectedWorkspace, localizedCopy) ? (
            <Text numberOfLines={1} style={styles.selectorMeta}>{workspaceMeta(selectedWorkspace, localizedCopy)}</Text>
          ) : null}
          {ready && !loading && !selectedWorkspace ? <Text numberOfLines={1} style={styles.selectorMeta}>{formatCopyFrom(localizedCopy, "text_2e046dd497", [workspaces.length])}</Text> : null}
        </View>
      </Pressable>
      {!ready && failure && onRetry ? <Pressable accessibilityRole="button" disabled={retrying} accessibilityState={{disabled:retrying,busy:retrying}} onPress={onRetry} style={styles.secondaryButton}><Text style={styles.secondaryButtonText}>{retrying ? localizedCopy.observationRefreshing : localizedCopy.setupRetry}</Text></Pressable> : null}
      {statusControl}
      {onOpenLayoutMenu ? <Pressable accessibilityRole="button" accessibilityLabel={localizedCopy.text_1744b62533} aria-expanded={layoutMenuOpen}
        {...(Platform.OS === 'web' ? { title: localizedCopy.text_1744b62533, 'aria-haspopup': 'menu' as const } : {})}
        onPress={onOpenLayoutMenu} style={({hovered,pressed}:any)=>[styles.layoutMenuButton, { width: 34, height: 36 },(hovered||pressed)&&styles.layoutMenuHover]}><Icon name="Ellipsis" size={18} color={theme.colors.foregroundMuted} /></Pressable> : null}
      </View>
      {open ? (
        <View style={styles.selectorExpanded}>
          <View style={styles.filterRow}>
            {currentCreator ? <Pressable testID="workspace-same-creator" accessibilityRole="button" accessibilityLabel={`${localizedCopy.sameCreatorSession} · ${sameCreatorCount}`} accessibilityState={{selected:sameCreatorActive}}
              {...(Platform.OS === 'web' ? {'aria-pressed':sameCreatorActive} : {})}
              onPress={() => {setCreatorFilter(sameCreatorActive ? null : currentCreator);setCreatorPickerOpen(false);}}
              style={[styles.filterButton,sameCreatorActive && styles.filterButtonActive]}><Text style={[styles.filterButtonText,sameCreatorActive && styles.filterButtonTextActive]}>{localizedCopy.sameCreatorSession} · {sameCreatorCount}</Text></Pressable> : null}
            <Pressable accessibilityRole="button" accessibilityLabel={localizedCopy.creatorFilter} accessibilityState={{ selected: Boolean(selectedCreator), expanded: creatorPickerOpen }} onPress={() => { setCreatorPickerOpen(value => !value); }} style={[styles.filterButton, selectedCreator && styles.filterButtonActive, {maxWidth:220,flexDirection:"row",alignItems:"center",gap:4}]}><Text numberOfLines={1} style={[styles.filterButtonText, selectedCreator && styles.filterButtonTextActive]}>{localizedCopy.creatorFilter}{selectedCreator ? `: ${creatorLabel(selectedCreator)}` : ''}</Text><Icon name="ChevronDown" size={12} color={theme.colors.foregroundMuted}/></Pressable>
            {filters.map((item) => (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityState={{ selected: filter === item.id }}
                {...(Platform.OS === 'web' ? { 'aria-pressed': filter === item.id } : {})}
                onPress={() => onFilter(item.id)}
                style={[styles.filterButton, filter === item.id && styles.filterButtonActive]}
              >
                <Text style={[styles.filterButtonText, filter === item.id && styles.filterButtonTextActive]}>{item.label}</Text>
                {ready ? <Text style={[styles.filterCount, filter === item.id && styles.filterCountActive]}>{item.count}</Text> : null}
              </Pressable>
            ))}
          </View>
          {creatorPickerOpen ? <View style={{marginTop:6, borderWidth:1, borderColor:theme.colors.border, borderRadius:6}}>
            <Pressable accessibilityRole="button" onPress={() => {setCreatorFilter(null);setCreatorPickerOpen(false);}} style={styles.layoutMenuItem}><Text style={styles.filterButtonText}>{localizedCopy.allCreatorSessions}</Text></Pressable>
            <FlatList style={{maxHeight:160}} data={creatorOptions} keyExtractor={item=>item.agentId} keyboardShouldPersistTaps="handled" renderItem={({item})=><Pressable accessibilityRole="button" accessibilityState={{selected:item.agentId===selectedCreator}} onPress={()=>{setCreatorFilter(item.agentId);setCreatorPickerOpen(false);}} style={styles.layoutMenuItem}><Text numberOfLines={2} style={styles.filterButtonText}>{creatorLabel(item.agentId)} ({item.count})</Text></Pressable>} ListEmptyComponent={<Text style={styles.layoutMenuHint}>{localizedCopy.noCreatorSessions}</Text>} />
          </View> : null}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5, marginTop: 7 }}>
            <TextInput
              accessibilityLabel={localizedCopy.workspaceSearchPlaceholder}
              onChangeText={setSearch}
              placeholder={localizedCopy.workspaceSearchPlaceholder}
              placeholderTextColor={theme.colors.foregroundMuted}
              returnKeyType="search"
              style={[styles.targetInput, { flex: 1, minWidth: 0, fontSize: 12, minHeight: 31, paddingVertical: 4 }]}
              value={search}
            />
            {search ? <Pressable accessibilityLabel={localizedCopy.workspaceSearchClear} accessibilityRole="button" onPress={() => setSearch("")} style={{ paddingHorizontal: 7, paddingVertical: 5 }}><Text style={styles.workspaceOptionActionText}>×</Text></Pressable> : null}
            {onBatch?<Pressable accessibilityRole="button" onPress={()=>setBatchMode(value=>!value)} style={[styles.filterButton,{minHeight:31,paddingHorizontal:10}]}><Text style={styles.filterButtonText}>{batchMode ? localizedCopy.batchExit : localizedCopy.batchManage}</Text></Pressable>:null}
          </View>
          {latestCommitProgress && latestCommitProgress.total > latestCommitProgress.completed ? <Text style={[styles.selectorListLabel, { marginTop: 5 }]}>{formatCopyFrom(localizedCopy, "workspaceActivityProgress", [latestCommitProgress.completed, latestCommitProgress.total])}</Text> : null}
          {onBatch && (batchAvailable||batchMode) ? <View style={[styles.filterRow, { flexWrap: 'wrap', marginTop: 6 }]}>
            {batchAvailable ? <Pressable accessibilityRole="button" onPress={onBatchResults} style={styles.filterButton}><Text style={styles.filterButtonText}>{localizedCopy.batchResults}</Text></Pressable> : null}
            {batchMode ? <>
              <Pressable accessibilityRole="button" disabled={batchBusy} onPress={() => setChecked(selectedTargets.length === selectable.length ? new Set() : new Set(selectable.map(workspace => workspace.id)))} style={styles.filterButton}><Text style={styles.filterButtonText}>{selectedTargets.length > 0 && selectedTargets.length === selectable.length ? localizedCopy.batchClear : localizedCopy.batchSelectAll}</Text></Pressable>
              <Text style={styles.filterButtonText}>{localizedCopy.batchSelected} {selectedCount}</Text>
              {(filter === 'history' ? (['restore', 'delete'] as const) : (['remove'] as const)).filter(action => action === 'remove' ? !!onRemoveWorkspace : action === 'restore' ? !!onRestoreWorkspace : !!onPermanentDeleteWorkspace).map(action => <Pressable key={action} accessibilityRole="button" disabled={batchBusy || !selectedTargets.length} onPress={() => { onBatch(selectedTargets, action); }} style={[styles.filterButton, (batchBusy || !selectedTargets.length) && { opacity: 0.45 }]}><Text style={styles.filterButtonText}>{action === 'remove' ? localizedCopy.batchRemove : action === 'restore' ? localizedCopy.batchRestore : localizedCopy.batchDelete}</Text></Pressable>)}
            </> : null}
          </View> : null}
          <View style={styles.selectorListHeader}>
            <Text style={styles.selectorListLabel}>{zh?'工作区':localizedCopy.text_205b4561ed}</Text>
            {onViewMode ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flex: 1, paddingHorizontal: 8 }}>
              {(['list','tree'] as const).map(mode => <Pressable key={mode} testID={`workspace-view-${mode}`} accessibilityRole="button" accessibilityState={{selected: viewMode === mode}} {...(Platform.OS === 'web' ? { 'aria-pressed': viewMode === mode } : {})} onPress={() => onViewMode(mode)} style={[styles.filterButton, viewMode === mode && styles.filterButtonActive]}><Text style={[styles.filterButtonText, viewMode === mode && styles.filterButtonTextActive]}>{mode === 'list' ? zh ? '列表' : 'List' : zh ? '层级' : 'Tree'}</Text></Pressable>)}
              <Text numberOfLines={1} style={[styles.selectorListLabel, { flexShrink: 1 }]}>{viewMode === 'list' ? zh ? '待核对优先 · 最近改动 ↓' : 'Unchecked first · Recent changes ↓' : zh ? '按组待核对 · 最近改动 ↓' : 'Attention in group · Recent changes ↓'}</Text>
            </View> : null}
            {ready ? <Text style={styles.selectorListCount}>{search ? `${searchedWorkspaces.length}${localizedCopy.text_42099b4af0}${scopedVisible.length}` : `${scopedVisible.length}${localizedCopy.text_42099b4af0}${workspaceTotal}`}</Text> : null}
          </View>
          <FlatList
            testID="workbench-workspace-list"
            ref={listRef}
            onScroll={event => {
              const offset = event.nativeEvent.contentOffset.y;
              if (offset !== scrollY.current) onScrollActivity?.();
              scrollY.current = offset;
            }}
            onViewableItemsChanged={onViewableItemsChanged}
            viewabilityConfig={viewabilityConfig}
            scrollEventThrottle={16}
            extraData={[batchMode, checked, batchBusy, lifecycleBusyWorkspaceIds]}
            data={treeRows}
            getItemLayout={(_, index) => ({ length: WORKSPACE_OPTION_HEIGHT, offset: WORKSPACE_OPTION_HEIGHT * index, index })}
            keyExtractor={(row) => row.node.key}
            initialNumToRender={12}
            keyboardShouldPersistTaps="handled"
            maxToRenderPerBatch={20}
            nestedScrollEnabled
            removeClippedSubviews
            renderItem={({ item: { node, depth } }) => <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: WORKSPACE_OPTION_HEIGHT, paddingLeft: workspaceIndent(depth) }}>
              {node.children.length ? <Pressable accessibilityRole="button" accessibilityLabel={`${localizedCopy.sourceExpand} ${node.source.displayName}`} accessibilityState={{ expanded: Boolean(search.trim()) || !collapsedSources.has(node.key) }} disabled={Boolean(search.trim())} onPress={() => setCollapsedSources(prior => { const next = new Set(prior); next.has(node.key) ? next.delete(node.key) : next.add(node.key); return next; })} style={{ width: 21, paddingHorizontal: 4, paddingVertical: 10 }}><Icon name={search.trim() || !collapsedSources.has(node.key) ? 'ChevronDown' : 'ChevronRight'} size={13} color={theme.colors.foregroundMuted} /></Pressable> : depth > 0 ? <View style={{ width: 21 }} /> : null}
              {node.match && node.workspace ? <View style={{ flex: 1, minWidth: 0 }}><WorkspaceOption
                onSelect={batchMode ? toggleChecked : onSelect}
                checkbox={batchMode}
                checked={checked.has(node.workspace.id)}
                selectionDisabled={batchMode && (batchBusy || !selectable.some(item => item.id === node.workspace!.id))}
                selected={node.workspace.id === selectedWorkspaceId}
                styles={styles} theme={theme} workspace={node.workspace}
                onRemove={onRemoveWorkspace} onRestore={onRestoreWorkspace}
                onPermanentDelete={onPermanentDeleteWorkspace} onInspect={onInspectWorkspace}
                groupCount={node.children.length ? node.members.length : undefined}
                space={cacheInventory && spaceByInstance.has(workspaceInstanceKey(node.workspace)) ? <View style={{ maxWidth: 104, alignItems: 'flex-end' }}><Text numberOfLines={1} style={styles.workspaceOptionMeta}>{zh ? '目录 ' : 'Dir '}{cacheUsageText(spaceByInstance.get(workspaceInstanceKey(node.workspace))?.usage, zh)}</Text><Text numberOfLines={1} style={styles.workspaceOptionMeta}>{cacheRelationship((cacheInventory.resources || []).filter(resource => spaceByInstance.get(workspaceInstanceKey(node.workspace!))?.resourceIds.includes(resource.id)), zh)}</Text></View> : null}
                busy={Boolean(lifecycleBusyWorkspaceIds?.includes(node.workspace.id))}
              /></View> : <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 5 }}><Text numberOfLines={1} style={[styles.workspaceOptionMeta, { flexShrink: 1 }]}>{node.source.displayName}</Text><Text style={styles.selectorListCount}>{node.members.length}</Text></View>}
              {batchMode && node.children.length ? <Pressable accessibilityRole="button" accessibilityLabel={`${localizedCopy.sourceSelectGroup} ${node.source.displayName}`} disabled={batchBusy} onPress={() => setChecked(prior => new Set([...prior, ...node.members.filter(member => selectable.some(item => item.id === member.id)).map(member => member.id)]))} style={styles.workspaceOptionAction}><Text style={styles.workspaceOptionActionText}>{localizedCopy.sourceSelectGroup}</Text></Pressable> : null}
            </View>}
            showsVerticalScrollIndicator={treeRows.length > 7}
            style={styles.workspaceOptionList}
            windowSize={7}
            ListEmptyComponent={ready && !loading ? <Text style={styles.emptyText}>{selectedCreator ? localizedCopy.creatorFilterEmpty : search ? localizedCopy.workspaceSearchEmpty : localizedCopy.text_daa32fe25c}</Text> : null}
          />
          {!selectedCreator && filter === "all" && orphanCandidates?.length ? <View style={{ maxHeight: 170 }}>
            <Text style={styles.selectorListLabel}>{localizedCopy.orphanHeading} · {orphanCandidates.length}</Text>
            <FlatList data={orphanCandidates} keyExtractor={(item) => item.id} nestedScrollEnabled
              renderItem={({ item }) => <Pressable accessibilityRole="button" accessibilityLabel={`${item.resume ? localizedCopy.orphanResume : localizedCopy.orphanCandidate} ${item.name}`} onPress={() => onOpenOrphan?.(item.id)} style={styles.workspaceOption}>
                <View style={styles.workspaceOptionCopy}>
                  <Text numberOfLines={1} style={styles.workspaceOptionTitle}>{item.name}</Text>
                  <Text numberOfLines={1} style={styles.workspaceOptionMeta}>{item.resume ? localizedCopy.orphanResume : localizedCopy.orphanCandidate} · {repositoryCountLabel(item.repositoryCount, localizedCopy)}</Text>
                </View>
              </Pressable>} />
          </View> : null}
        </View>
      ) : null}
    </View>
  );
}

function WorkspaceOption({ workspace, selected, onSelect, onRemove, onRestore, onPermanentDelete, onInspect, busy, groupCount, space, checkbox = false, checked = false, selectionDisabled = false, theme, styles }: {
  workspace: WorkspaceSummary;
  selected: boolean;
  onSelect: (id: string) => void;
  onRemove?: (workspace: WorkspaceSummary) => void;
  onRestore?: (workspace: WorkspaceSummary) => void;
  onPermanentDelete?: (workspace: WorkspaceSummary) => void;
  onInspect?: (workspace: WorkspaceSummary) => void;
  busy: boolean;
  groupCount?: number;
  space?: ReactNode;
  checkbox?: boolean; checked?: boolean; selectionDisabled?: boolean;
  theme: PanelProps["theme"];
  styles: ReturnType<typeof makeStyles>;
}) {
  const localizedCopy = useWorkbenchCopy();
  const removed = workspace.state === "removed";
  const zh = useWorkbenchLocale() === 'zh-CN';
  const pending = workspace.state === "deletion_pending";
  const status = isMainWorkspace(workspace)
    ? ""
    : pending
        ? localizedCopy.workspaceStateDeletionPending
      : removed
        ? localizedCopy.workspaceStateRemoved
        : workspace.state === "create_failed"
          ? localizedCopy.workspaceStateCreateFailed
    : workspace.dirty
    ? localizedCopy.workspaceStatusDirty
    : workspace.unpushed
      ? localizedCopy.workspaceStatusUnpushed
      : workspace.blockerCount > 0
        ? localizedCopy.workspaceStatusNeedsReview
        : workspace.state !== "active"
          ? workspace.state === "removed" ? localizedCopy.workspaceStateRemoved : workspace.state
          : "";
  const statusTone = isMainWorkspace(workspace)
    ? observerAccent(theme)
    : pending
    ? theme.colors.statusWarning
    : removed
    ? theme.colors.foregroundMuted
    : workspace.state === "create_failed"
    ? theme.colors.statusDanger
    : workspace.dirty || workspace.unpushed || workspace.blockerCount > 0
    ? theme.colors.statusWarning
    : workspace.observationStale || workspace.dirty === null
    ? theme.colors.foregroundMuted
    : theme.colors.statusSuccess;
  const workspaceDates = [
    workspace.createdAt ? formatCopyFrom(localizedCopy, "workspaceCreatedShort", [formatCompactRelativeAge(workspace.createdAt, localizedCopy)]) : null,
    workspace.latestCommitAt ? formatCopyFrom(localizedCopy, "workspaceCommitShort", [formatCompactRelativeAge(workspace.latestCommitAt, localizedCopy)]) : null,
  ].filter(Boolean);
  const source = readWorkspaceLineage(workspace.lineage)?.parent;
  const meta = [repositoryCountLabel(workspace.repositoryCount, localizedCopy), ...workspaceDates, source ? `${zh ? '来源' : 'Source'}: ${source.displayName || source.id}` : null].filter(Boolean).join(" · ");
  return (
    <View testID={`workspace-option-${workspace.id}`} style={[styles.workspaceOption, selected && styles.workspaceOptionActive]}>
      <Pressable
        accessibilityRole={checkbox ? "checkbox" : "button"}
        accessibilityState={checkbox ? { checked, disabled: selectionDisabled } : { selected }}
        disabled={selectionDisabled}
        onPress={() => onSelect(workspace.id)}
        style={{ alignItems: "center", flex: 1, flexDirection: "row", gap: 7, minWidth: 0 }}
      >
        {checkbox ? <Icon name={checked ? 'SquareCheck' : 'Square'} size={16} color={checked ? observerAccent(theme) : theme.colors.foregroundMuted}/> : null}
        <View style={[styles.workspaceStatusDot, { backgroundColor: statusTone }]} />
        <View style={styles.workspaceOptionCopy}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}><Text numberOfLines={1} style={[styles.workspaceOptionTitle, { flexShrink: 1 }]}>{workspaceDisplayName(workspace, localizedCopy)}</Text>{groupCount ? <Text style={styles.selectorListCount}>{groupCount}</Text> : null}</View>
          <Text numberOfLines={1} style={styles.workspaceOptionMeta}>{meta}</Text>
        </View>
        {status && status !== "active" ? <Text numberOfLines={1} style={[styles.workspaceOptionState, { color: statusTone }]}>{status}</Text> : null}
        {space}
      </Pressable>
      {!checkbox && !isMainWorkspace(workspace) ? <View accessibilityState={{ busy }} style={styles.workspaceOptionActions}>
        {busy ? <ActivityIndicator size="small" color={theme.colors.foregroundMuted} /> : null}
        {onInspect ? <Pressable accessibilityLabel={localizedCopy.workspaceDeleteImpact} accessibilityRole="button" disabled={busy} onPress={() => onInspect(workspace)} style={styles.workspaceOptionAction}><Icon name="Info" size={15} color={theme.colors.foregroundMuted}/></Pressable> : null}
        {pending && onRestore ? <Pressable accessibilityLabel={localizedCopy.workspaceRestore} accessibilityRole="button" disabled={busy} onPress={() => onRestore(workspace)} style={styles.workspaceOptionAction}><Text style={[styles.workspaceOptionActionText, { color: observerAccent(theme) }]}>↩</Text></Pressable> : null}
        {!removed && !pending && onRemove ? <Pressable accessibilityLabel={localizedCopy.workspaceDelete} accessibilityRole="button" disabled={busy} onPress={() => onRemove(workspace)} style={styles.workspaceOptionAction}><Icon name="CircleX" size={15} color={observerAccent(theme)} /></Pressable> : null}
        {removed && onRestore ? <Pressable accessibilityLabel={localizedCopy.workspaceRestore} accessibilityRole="button" disabled={busy} onPress={() => onRestore(workspace)} style={styles.workspaceOptionAction}><Text style={[styles.workspaceOptionActionText, { color: observerAccent(theme) }]}>↩</Text></Pressable> : null}
        {removed && onPermanentDelete ? <Pressable accessibilityLabel={localizedCopy.workspacePermanentDelete} accessibilityRole="button" disabled={busy} onPress={() => onPermanentDelete(workspace)} style={styles.workspaceOptionAction}><Icon name="CircleX" size={15} color={theme.colors.statusDanger} /></Pressable> : null}
      </View> : null}
    </View>
  );
}
