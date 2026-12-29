import { controlTitle } from './control-title';
import { useQueryClient } from '@tanstack/react-query';
import type { PluginAgentPanelProps, PluginWorkspacePanelProps } from '@getpaseo/plugin/client';
import { useMemo, useRef, useState, useLayoutEffect, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { BackHandler, Platform, Pressable, Text, View, type ViewToken } from 'react-native';
import { workspaceInstanceKey } from '../../shared/workspace-lineage';
import type { CacheListResult } from '../../shared/cache-management';
import { formatCopyFrom } from '../../shared/copy';
import { cacheRelationship, cacheUsageText } from '../cache-presentation';
import { anchoredOffset } from '../graph/continuity';
import { useWorkbenchCopy, useWorkbenchLocale } from '../i18n';
import { touchInput } from '../input-mode';
import { matchesWorkspaceSearch, type WorkspaceFilter, type WorkspaceSummary } from '../model';
import { FlatList, Icon, useToast } from '../native-components';
import { workbenchTones } from '../theme';
import { batchEligible, type BatchAction } from '../workspace-batch';
import { useWorkspaceChecks, type CheckWorkspaceStatus } from '../use-workspace-checks';
import { applyStatusCheck, cachedWorkspaceSignals, workspaceCategories, workspaceCheckScope } from '../workspace-filter';
import {
  pickerOrder,
  workspaceForest,
  workspaceTreeRows,
  workspaceListRows,
  workspaceIndent,
  type WorkspaceTreeRow,
} from '../workspace-tree';
import { WorkspaceListHeader, WorkspaceListEmpty } from './workspace-list-header';
import { WorkspaceOption } from './workspace-option';
import { WorkspaceFilters } from './workspace-filters';
import { makeStyles, repositoryCountLabel, workspaceDisplayName, workspaceMeta } from './ui';

type PanelProps = PluginWorkspacePanelProps | PluginAgentPanelProps;

type OrphanCandidate = { id: string; name: string; repositoryCount: number; resume?: boolean };
type PickerRow = WorkspaceTreeRow | { candidate: OrphanCandidate };
const rowKey = (row: PickerRow) => ('node' in row ? 'workspace:' + row.node.key : 'candidate:' + row.candidate.id);

type SelectorProps = {
  workspaces: WorkspaceSummary[];
  historyWorkspaces: WorkspaceSummary[];
  project: string;
  width: number;
  compact: boolean;
  orphanCandidates?: OrphanCandidate[];
  selectedWorkspace?: WorkspaceSummary;
  selectedWorkspaceId: string;
  filter: WorkspaceFilter;
  open: boolean;
  loading: boolean;
  ready?: boolean;
  failure: string | null;
  onRetry?: () => void;
  retrying?: boolean;
  onToggle: () => void;
  onClose: () => void;
  refreshRevision: number;
  checkStatus?: CheckWorkspaceStatus;
  onFilter: (filter: WorkspaceFilter) => void;
  onSelect: (id: string) => void;
  onOpenOrphan?: (id: string) => void;
  onRemoveWorkspace?: (workspace: WorkspaceSummary) => void;
  onRestoreWorkspace?: (workspace: WorkspaceSummary) => void;
  onPermanentDeleteWorkspace?: (workspace: WorkspaceSummary) => void;
  onInspectWorkspace?: (workspace: WorkspaceSummary) => void;
  lifecycleBusyWorkspaceIds?: readonly string[];
  onBatch?: (targets: WorkspaceSummary[], action: BatchAction) => void;
  batchBusy?: boolean;
  batchAvailable?: boolean;
  onBatchResults?: () => void;
  onOpenLayoutMenu?: () => void;
  layoutMenuOpen?: boolean;
  latestCommitProgress?: { completed: number; total: number } | null;
  onVisibleWorkspaces?: (ids: string[]) => void;
  onScrollActivity?: () => void;
  statusControl?: ReactNode;
  viewMode?: 'list' | 'tree';
  onViewMode?: (view: 'list' | 'tree') => void;
  cacheInventory?: CacheListResult;
  theme: PanelProps['theme'];
  styles: ReturnType<typeof makeStyles>;
};

export function WorkspaceSelector(props: SelectorProps) {
  const {
    workspaces,
    selectedWorkspace: selected,
    open,
    onToggle,
    onClose,
    loading,
    ready = true,
    failure,
    retrying = false,
    onRetry,
    onOpenLayoutMenu,
    layoutMenuOpen,
    statusControl,
    theme,
    styles,
  } = props;
  const localizedCopy = useWorkbenchCopy();
  const checks = useWorkspaceChecks(open, props.checkStatus);
  const selectedWorkspace = selected && applyStatusCheck(selected, checks.results?.get(selected.id));
  const name = workspaceDisplayName(selectedWorkspace, localizedCopy);
  const meta = selectedWorkspace && workspaceMeta(selectedWorkspace, localizedCopy);
  const failed = !selectedWorkspace && !loading && !!failure;
  const subtitle =
    meta?.label ??
    (failed
      ? failure
      : ready && !loading
        ? formatCopyFrom(localizedCopy, 'text_2e046dd497', [workspaces.length])
        : localizedCopy.text_80bf719ff7);
  const title = name + ' · ' + (meta?.title ?? subtitle);
  const trigger = useRef<View>(null);
  const toast = useToast();
  useLayoutEffect(() => {
    if (!open || Platform.OS === 'web') return;
    const sub = BackHandler?.addEventListener?.('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub?.remove();
  }, [open, onClose]);
  const [creatorFilter, setCreatorFilter] = useState<string | null>(null);
  const [collapsedSources, setCollapsedSources] = useState<Set<string>>(new Set());
  const dismiss = () => {
    onClose();
    trigger.current?.focus();
  };
  return (
    <>
      <View testID="workbench-workspace-header" style={styles.selector}>
        <Pressable
          ref={controlTitle(title, trigger)}
          testID="workbench-workspace-selector-toggle"
          aria-expanded={open}
          accessibilityRole="button"
          accessibilityState={{ expanded: open, busy: loading }}
          accessibilityLabel={title}
          onLongPress={touchInput() ? () => toast.show(title) : undefined}
          onPress={onToggle}
          style={({ hovered, pressed, focused }: any) => [
            styles.selectorButton,
            (hovered || pressed || focused || open) && styles.rowHover,
          ]}
        >
          <View style={styles.selectorValueRow}>
            <Text testID="workspace-selector-name" numberOfLines={1} style={styles.selectorValue}>
              {name}
            </Text>
            <Icon name={open ? 'ChevronUp' : 'ChevronDown'} size={15} color={theme.colors.foregroundMuted} />
          </View>
          <Text
            testID="workspace-selector-subtitle"
            numberOfLines={1}
            style={[styles.selectorMeta, failed && styles.selectorFailure]}
          >
            {subtitle}
          </Text>
        </Pressable>
        {!ready && failure && onRetry ? (
          <Pressable
            accessibilityRole="button"
            disabled={retrying}
            accessibilityState={{ disabled: retrying, busy: retrying }}
            onPress={onRetry}
            style={styles.secondaryButton}
          >
            <Text style={styles.secondaryButtonText}>
              {retrying ? localizedCopy.observationRefreshing : localizedCopy.setupRetry}
            </Text>
          </Pressable>
        ) : null}
        {statusControl}
        {onOpenLayoutMenu ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={localizedCopy.text_1744b62533}
            aria-expanded={layoutMenuOpen}
            ref={controlTitle(localizedCopy.text_1744b62533)}
            {...(Platform.OS === 'web' ? { 'aria-haspopup': 'menu' as const } : {})}
            onPress={onOpenLayoutMenu}
            style={({ hovered, pressed }: any) => [
              styles.layoutMenuButton,
              { width: touchInput() ? 44 : 34, height: touchInput() ? 44 : 36 },
              (hovered || pressed) && styles.layoutMenuHover,
            ]}
          >
            <Icon name="Ellipsis" size={18} color={theme.colors.foregroundMuted} />
          </Pressable>
        ) : null}
      </View>
      {open ? (
        <View style={styles.selectorOverlay}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={localizedCopy.text_4d0b4688c7}
            testID="workspace-picker-dismiss"
            {...(Platform.OS === 'web' ? { tabIndex: -1 as const } : {})}
            onPress={dismiss}
            style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
          />
          <WorkspacePicker
            {...props}
            checks={checks}
            creatorFilter={creatorFilter}
            setCreatorFilter={setCreatorFilter}
            collapsedSources={collapsedSources}
            setCollapsedSources={setCollapsedSources}
            dismiss={dismiss}
            onSelect={(id) => {
              trigger.current?.focus();
              props.onSelect(id);
            }}
          />
        </View>
      ) : null}
    </>
  );
}

// Search results, source trees and batch state only exist while the picker is open.
function WorkspacePicker({
  project,
  width,
  compact,
  workspaces: roster,
  checks,
  checkStatus,
  refreshRevision,
  historyWorkspaces,
  selectedWorkspace,
  selectedWorkspaceId,
  filter,
  loading,
  ready = true,
  latestCommitProgress,
  onFilter,
  onSelect,
  onClose,
  onBatch,
  batchBusy = false,
  batchAvailable = false,
  onBatchResults,
  onVisibleWorkspaces,
  onScrollActivity,
  viewMode = 'list',
  onViewMode,
  cacheInventory,
  orphanCandidates,
  onOpenOrphan,
  onRemoveWorkspace,
  onRestoreWorkspace,
  onPermanentDeleteWorkspace,
  onInspectWorkspace,
  lifecycleBusyWorkspaceIds,
  theme,
  styles,
  creatorFilter,
  setCreatorFilter,
  collapsedSources,
  setCollapsedSources,
  dismiss,
}: SelectorProps & {
  checks: ReturnType<typeof useWorkspaceChecks>;
  creatorFilter: string | null;
  setCreatorFilter: Dispatch<SetStateAction<string | null>>;
  collapsedSources: Set<string>;
  setCollapsedSources: Dispatch<SetStateAction<Set<string>>>;
  dismiss(): void;
}) {
  const localizedCopy = useWorkbenchCopy();
  const [search, setSearch] = useState('');
  const zh = useWorkbenchLocale() === 'zh-CN';
  const [creatorPickerOpen, setCreatorPickerOpen] = useState(false);
  const client = useQueryClient();
  const touch = touchInput(),
    rowHeight = touch ? 48 : 42;
  const [order, setOrder] = useState<Set<string> | null>(null);
  const snapshot = useMemo(
    () => cachedWorkspaceSignals(client, project, order ? pickerOrder(order, roster) : roster),
    [client, project, order, roster],
  );
  useLayoutEffect(() => {
    if (order && snapshot.some((row) => !order.has(workspaceInstanceKey(row))))
      setOrder(new Set(snapshot.map(workspaceInstanceKey)));
  }, [order, snapshot]);
  const workspaces = useMemo(
    () =>
      snapshot.map((row) => {
        const current =
          selectedWorkspace && workspaceInstanceKey(row) === workspaceInstanceKey(selectedWorkspace)
            ? selectedWorkspace
            : row;
        return applyStatusCheck(current, checks.results?.get(row.id));
      }),
    [snapshot, selectedWorkspace, checks.results],
  );
  const categories = useMemo(
    () => workspaceCategories(workspaces, historyWorkspaces, filter, creatorFilter),
    [workspaces, historyWorkspaces, filter, creatorFilter],
  );
  const { visible: scopedVisible } = categories;
  const pending = categories.pending[filter];
  const [batchMode, setBatchMode] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  useLayoutEffect(() => {
    setChecked((previous) => (previous.size ? new Set() : previous));
  }, [search, filter, batchMode, creatorFilter]);
  const { cancel } = checks;
  useLayoutEffect(() => cancel, [search, filter, batchMode, creatorFilter, cancel]);
  const canCheck = !!checkStatus && !batchMode;
  const checkScope = useMemo(
    () => (canCheck ? workspaceCheckScope(categories.scope, filter, search) : undefined),
    [canCheck, filter, categories.scope, search],
  );
  const listRef = useRef<import('react-native').FlatList<PickerRow>>(null);
  const scrollY = useRef(0);
  const visibleRows = useRef(onVisibleWorkspaces);
  visibleRows.current = onVisibleWorkspaces;
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 10 }).current;
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ViewToken<PickerRow>[] }) => {
    visibleRows.current?.(
      viewableItems.flatMap(({ item }) =>
        'node' in item && item.node.workspace && item.node.match && item.node.workspace.state !== 'removed'
          ? [item.node.workspace.id]
          : [],
      ),
    );
  }).current;
  const previousRows = useRef<string[]>([]);
  const previousScope = useRef('');
  const searchedWorkspaces = useMemo(
    () => (search.trim() ? scopedVisible.filter((row) => matchesWorkspaceSearch(row, search)) : scopedVisible),
    [scopedVisible, search],
  );
  const forest = useMemo(
    () => (viewMode === 'tree' ? workspaceForest([...workspaces, ...historyWorkspaces], searchedWorkspaces) : []),
    [viewMode, workspaces, historyWorkspaces, searchedWorkspaces],
  );
  const treeRows = useMemo(
    () =>
      viewMode === 'list'
        ? workspaceListRows(searchedWorkspaces)
        : workspaceTreeRows(forest, collapsedSources, Boolean(search.trim())),
    [viewMode, searchedWorkspaces, forest, collapsedSources, search],
  );
  const spaceByInstance = useMemo(() => {
    if (compact) return undefined;
    const resources = new Map(cacheInventory?.resources?.map((resource) => [resource.id, resource]));
    return new Map(
      cacheInventory?.workspaces.map((item) => {
        const matches = item.resourceIds.flatMap((id) => {
          const resource = resources.get(id);
          return resource ? [resource] : [];
        });
        return [
          item.instance,
          {
            usage: (zh ? '目录 ' : 'Dir ') + cacheUsageText(item.usage, zh),
            relationship: cacheRelationship(matches, zh),
          },
        ];
      }),
    );
  }, [cacheInventory?.resources, cacheInventory?.workspaces, compact, zh]);
  const selectable = useMemo(
    () =>
      batchMode
        ? searchedWorkspaces.filter(
            (workspace) =>
              batchEligible(workspace, filter === 'history' ? 'delete' : 'remove') &&
              !lifecycleBusyWorkspaceIds?.includes(workspace.id),
          )
        : [],
    [batchMode, searchedWorkspaces, filter, lifecycleBusyWorkspaceIds],
  );
  const eligible = useMemo(() => new Set(selectable.map((row) => row.id)), [selectable]);
  const selectedTargets = selectable.filter((workspace) => checked.has(workspace.id));
  const selectedCount = searchedWorkspaces.filter((workspace) => checked.has(workspace.id)).length;
  const toggleChecked = (id: string) =>
    setChecked((prior) => {
      const next = new Set(prior);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const scope = `${viewMode}:${filter}:${search}:${creatorFilter || ''}`;
  // One virtual list keeps the last unclaimed row reachable in a short pane.
  // Candidates never enter the roster, observation demand or batch targets.
  const orphans = useMemo(() => {
    if (filter !== 'all' || creatorFilter || batchMode) return [];
    const query = search.trim().toLocaleLowerCase();
    return (orphanCandidates ?? []).filter(
      (item) => !query || [item.id, item.name].some((text) => text.toLocaleLowerCase().includes(query)),
    );
  }, [filter, creatorFilter, batchMode, orphanCandidates, search]);
  const choices = useMemo<PickerRow[]>(
    () => (orphans.length ? [...treeRows, ...orphans.map((candidate) => ({ candidate }))] : treeRows),
    [treeRows, orphans],
  );
  const rowIds = useMemo(() => choices.map(rowKey), [choices]);
  useLayoutEffect(() => {
    setOrder(null);
  }, [scope, refreshRevision]);
  useLayoutEffect(() => {
    const ids = rowIds,
      old = previousRows.current;
    if (previousScope.current === scope && old.length && scrollY.current > 0) {
      const offset = anchoredOffset(old, ids, scrollY.current, rowHeight);
      if (offset !== scrollY.current) {
        scrollY.current = offset;
        listRef.current?.scrollToOffset({ offset, animated: false });
      }
    } else if (previousScope.current !== scope) {
      scrollY.current = 0;
      listRef.current?.scrollToOffset({ offset: 0, animated: false });
    }
    previousRows.current = ids;
    previousScope.current = scope;
  }, [rowIds, scope, rowHeight]);
  const tones = workbenchTones(theme.colors);
  const onPickerKey = (event: any) => {
    if (event.nativeEvent?.isComposing || event.defaultPrevented) return;
    if (event.key === 'Tab') {
      // Let the browser choose the next control. Pointer actions and dialogs
      // can also move focus, but must preserve the open picker and its search.
      const panel = event.currentTarget;
      requestAnimationFrame(() => {
        if (panel.isConnected && !panel.contains(panel.ownerDocument.activeElement)) onClose();
      });
      return;
    }
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (creatorPickerOpen) setCreatorPickerOpen(false);
    else if (search) setSearch('');
    else if (batchMode) setBatchMode(false);
    else dismiss();
  };
  return (
    <View
      testID="workspace-picker"
      style={styles.selectorExpanded}
      {...(Platform.OS === 'web' ? { onKeyDownCapture: onPickerKey } : {})}
    >
      <WorkspaceFilters
        width={width}
        theme={theme}
        styles={styles}
        compact={compact}
        viewMode={viewMode}
        onViewMode={onViewMode}
        ready={ready}
        roster={roster}
        historyWorkspaces={historyWorkspaces}
        selectedWorkspace={selectedWorkspace}
        search={search}
        setSearch={setSearch}
        creatorFilter={creatorFilter}
        setCreatorFilter={setCreatorFilter}
        creatorPickerOpen={creatorPickerOpen}
        setCreatorPickerOpen={setCreatorPickerOpen}
        filter={filter}
        onFilter={onFilter}
        counts={categories.counts}
        pending={categories.pending}
        batchMode={batchMode}
        onBatch={onBatch ? () => setBatchMode((value) => !value) : undefined}
        onSubmit={() => {
          if (search.trim() && !batchMode && !creatorPickerOpen && !orphans.length && searchedWorkspaces.length === 1)
            onSelect(searchedWorkspaces[0].id);
        }}
      />
      {latestCommitProgress && latestCommitProgress.total > latestCommitProgress.completed ? (
        <Text style={[styles.selectorListLabel, { marginTop: 5 }]}>
          {formatCopyFrom(localizedCopy, 'workspaceActivityProgress', [
            latestCommitProgress.completed,
            latestCommitProgress.total,
          ])}
        </Text>
      ) : null}
      {onBatch && (batchAvailable || batchMode) ? (
        <View style={[styles.filterRow, { flexWrap: 'wrap', marginTop: 6 }]}>
          {batchAvailable ? (
            <Pressable accessibilityRole="button" onPress={onBatchResults} style={styles.filterButton}>
              <Text style={styles.filterButtonText}>{localizedCopy.batchResults}</Text>
            </Pressable>
          ) : null}
          {batchMode ? (
            <>
              <Pressable
                accessibilityRole="button"
                disabled={batchBusy}
                onPress={() =>
                  setChecked(
                    selectedTargets.length === selectable.length
                      ? new Set()
                      : new Set(selectable.map((workspace) => workspace.id)),
                  )
                }
                style={styles.filterButton}
              >
                <Text style={styles.filterButtonText}>
                  {selectedTargets.length > 0 && selectedTargets.length === selectable.length
                    ? localizedCopy.batchClear
                    : localizedCopy.batchSelectAll}
                </Text>
              </Pressable>
              <Text style={styles.filterButtonText}>
                {localizedCopy.batchSelected} {selectedCount}
              </Text>
              {(filter === 'history' ? (['restore', 'delete'] as const) : (['remove'] as const))
                .filter((action) =>
                  action === 'remove'
                    ? !!onRemoveWorkspace
                    : action === 'restore'
                      ? !!onRestoreWorkspace
                      : !!onPermanentDeleteWorkspace,
                )
                .map((action) => (
                  <Pressable
                    key={action}
                    accessibilityRole="button"
                    disabled={batchBusy || !selectedTargets.length}
                    onPress={() => {
                      onBatch(selectedTargets, action);
                    }}
                    style={[styles.filterButton, (batchBusy || !selectedTargets.length) && { opacity: 0.45 }]}
                  >
                    <Text style={styles.filterButtonText}>
                      {action === 'remove'
                        ? localizedCopy.batchRemove
                        : action === 'restore'
                          ? localizedCopy.batchRestore
                          : localizedCopy.batchDelete}
                    </Text>
                  </Pressable>
                ))}
            </>
          ) : null}
        </View>
      ) : null}
      <WorkspaceListHeader
        checks={checks}
        scope={checkScope}
        shown={searchedWorkspaces.length}
        ready={ready}
        theme={theme}
        styles={styles}
      />
      <FlatList
        testID="workbench-workspace-list"
        ref={listRef}
        onScroll={(event) => {
          const offset = event.nativeEvent.contentOffset.y;
          if (offset === scrollY.current) return;
          if (offset > 0 && !order) setOrder(new Set(roster.map(workspaceInstanceKey)));
          onScrollActivity?.();
          scrollY.current = offset;
        }}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={viewabilityConfig}
        scrollEventThrottle={16}
        extraData={[batchMode, checked, batchBusy, lifecycleBusyWorkspaceIds]}
        data={choices}
        getItemLayout={(_, index) => ({ length: rowHeight, offset: rowHeight * index, index })}
        keyExtractor={rowKey}
        initialNumToRender={12}
        keyboardShouldPersistTaps="handled"
        maxToRenderPerBatch={20}
        nestedScrollEnabled
        removeClippedSubviews
        renderItem={({ item }) => {
          if ('candidate' in item) {
            const candidate = item.candidate;
            const label = candidate.resume ? localizedCopy.orphanResume : localizedCopy.orphanCandidate;
            return (
              <Pressable
                testID={'workbench-candidate-' + candidate.id}
                accessibilityRole="button"
                accessibilityLabel={label + ' ' + candidate.name}
                onPress={() => onOpenOrphan?.(candidate.id)}
                style={({ hovered, pressed }: any) => [
                  styles.workspaceOption,
                  { minHeight: rowHeight },
                  (hovered || pressed) && styles.rowHover,
                ]}
              >
                <Icon name="Folder" color={theme.colors.foregroundMuted} size={15} />
                <View style={styles.workspaceOptionCopy}>
                  <Text numberOfLines={1} style={styles.workspaceOptionTitle}>
                    {candidate.name}
                  </Text>
                  <Text numberOfLines={1} style={styles.workspaceOptionMeta}>
                    {label} · {repositoryCountLabel(candidate.repositoryCount, localizedCopy)}
                  </Text>
                </View>
                <Icon name="ChevronRight" color={theme.colors.foregroundMuted} size={14} />
              </Pressable>
            );
          }
          const { node, depth } = item;
          return (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                minHeight: rowHeight,
                paddingLeft: workspaceIndent(depth),
              }}
            >
              {node.children.length ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${localizedCopy.sourceExpand} ${node.source.displayName}`}
                  accessibilityState={{ expanded: Boolean(search.trim()) || !collapsedSources.has(node.key) }}
                  disabled={Boolean(search.trim())}
                  onPress={() =>
                    setCollapsedSources((prior) => {
                      const next = new Set(prior);
                      next.has(node.key) ? next.delete(node.key) : next.add(node.key);
                      return next;
                    })
                  }
                  style={{ width: 21, paddingHorizontal: 4, paddingVertical: 10 }}
                >
                  <Icon
                    name={search.trim() || !collapsedSources.has(node.key) ? 'ChevronDown' : 'ChevronRight'}
                    size={13}
                    color={theme.colors.foregroundMuted}
                  />
                </Pressable>
              ) : depth > 0 ? (
                <View style={{ width: 21 }} />
              ) : null}
              {node.match && node.workspace ? (
                <View style={{ flex: 1, minWidth: 0 }}>
                  <WorkspaceOption
                    filter={filter}
                    compact={compact}
                    onSelect={batchMode ? toggleChecked : onSelect}
                    rowHeight={rowHeight}
                    checkbox={batchMode}
                    checked={checked.has(node.workspace.id)}
                    selectionDisabled={batchMode && (batchBusy || !eligible.has(node.workspace.id))}
                    selected={node.workspace.id === selectedWorkspaceId}
                    styles={styles}
                    theme={theme}
                    workspace={node.workspace}
                    onRemove={onRemoveWorkspace}
                    onRestore={onRestoreWorkspace}
                    onPermanentDelete={onPermanentDeleteWorkspace}
                    onInspect={onInspectWorkspace}
                    groupCount={node.children.length ? node.members.length : undefined}
                    space={spaceByInstance?.get(workspaceInstanceKey(node.workspace))}
                    busy={Boolean(lifecycleBusyWorkspaceIds?.includes(node.workspace.id))}
                  />
                </View>
              ) : (
                <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                  <Text numberOfLines={1} style={[styles.workspaceOptionMeta, { flexShrink: 1 }]}>
                    {node.source.displayName}
                  </Text>
                  <Text style={styles.selectorListCount}>{node.members.length}</Text>
                </View>
              )}
              {batchMode && node.children.length ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${localizedCopy.sourceSelectGroup} ${node.source.displayName}`}
                  disabled={batchBusy}
                  onPress={() =>
                    setChecked(
                      (prior) =>
                        new Set([
                          ...prior,
                          ...node.members.filter((member) => eligible.has(member.id)).map((member) => member.id),
                        ]),
                    )
                  }
                  style={styles.workspaceOptionAction}
                  ref={controlTitle(localizedCopy.sourceSelectGroup)}
                >
                  <Icon name="SquareCheck" size={16} color={tones.blue} />
                </Pressable>
              ) : null}
            </View>
          );
        }}
        showsVerticalScrollIndicator={choices.length > 5}
        style={styles.workspaceOptionList}
        windowSize={7}
        ListEmptyComponent={
          ready && !loading && !orphans.length ? (
            <WorkspaceListEmpty
              checks={checks}
              scope={checkScope}
              pending={pending}
              fallback={creatorFilter ? localizedCopy.creatorFilterEmpty : localizedCopy.workspaceSearchEmpty}
              styles={styles}
            />
          ) : null
        }
      />
    </View>
  );
}
