import { controlTitle } from './control-title';
import { useMemo, type Dispatch, type SetStateAction } from 'react';
import { Pressable, Text, View } from 'react-native';
import { workspaceCreator, workspaceCreators } from '../../shared/workspace-creator';
import { useWorkbenchCopy, useWorkbenchLocale } from '../i18n';
import { touchInput } from '../input-mode';
import type { WorkspaceFilter, WorkspaceSummary } from '../model';
import { FlatList, Icon, useToast } from '../native-components';
import { workbenchTones } from '../theme';
import { WorkspaceViewMode } from './workspace-list-header';
import { FilterInput } from './filter-input';
import { isMainWorkspace, makeStyles } from './ui';

type Props = {
  theme: Parameters<typeof makeStyles>[0];
  styles: ReturnType<typeof makeStyles>;
  width: number;
  compact: boolean;
  ready: boolean;
  roster: WorkspaceSummary[];
  historyWorkspaces: WorkspaceSummary[];
  selectedWorkspace?: WorkspaceSummary;
  creatorFilter: string | null;
  setCreatorFilter(id: string | null): void;
  creatorPickerOpen: boolean;
  setCreatorPickerOpen: Dispatch<SetStateAction<boolean>>;
  viewMode: 'list' | 'tree';
  onViewMode?(mode: 'list' | 'tree'): void;
  batchMode: boolean;
  onBatch?: () => void;
  filter: WorkspaceFilter;
  counts: Record<WorkspaceFilter, number>;
  pending: Record<WorkspaceFilter, number>;
  onFilter(id: WorkspaceFilter): void;
  search: string;
  setSearch(value: string): void;
  onSubmit(): void;
};
export function WorkspaceFilters({
  theme,
  styles,
  width,
  compact,
  ready,
  roster,
  historyWorkspaces,
  selectedWorkspace,
  creatorFilter,
  setCreatorFilter,
  creatorPickerOpen,
  setCreatorPickerOpen,
  viewMode,
  onViewMode,
  batchMode,
  onBatch,
  filter,
  counts,
  pending,
  onFilter,
  search,
  setSearch,
  onSubmit,
}: Props) {
  const localizedCopy = useWorkbenchCopy();
  const zh = useWorkbenchLocale() === 'zh-CN';
  const { colors } = theme;
  const toast = useToast();
  const tones = workbenchTones(colors),
    touch = touchInput();
  const creators = useMemo(() => workspaceCreators([...roster, ...historyWorkspaces]), [roster, historyWorkspaces]);
  const creatorLabel = (id: string) => {
    const name = creators.find((creator) => creator.agentId === id)?.name;
    return name ? `${name} · ${id.slice(0, 8)}` : id.slice(0, 8);
  };
  const selectedCreator = creatorFilter;
  const currentCreator =
    selectedWorkspace && !isMainWorkspace(selectedWorkspace)
      ? workspaceCreator(selectedWorkspace?.creator)?.agentId
      : undefined;
  const sameCreatorActive = Boolean(currentCreator && selectedCreator === currentCreator);
  const sameCreatorCount = creators.find((creator) => creator.agentId === currentCreator)?.count || 0;

  // When the status filters already wrap, let the mode control share that
  // second row instead of squeezing the search field down to its clear icon.
  const wrapMode = width > 0 && width < (touch ? 296 : 280);
  const modeControl = onViewMode && (
    <WorkspaceViewMode value={viewMode} onChange={onViewMode} theme={theme} compact={compact} />
  );
  const batchLabel = batchMode ? localizedCopy.batchExit : localizedCopy.batchManage;
  const creatorTitle = selectedCreator ? creatorLabel(selectedCreator) : localizedCopy.creatorFilter;
  const filters: { id: WorkspaceFilter; label: string }[] = [
    { id: 'all', label: localizedCopy.text_778fc8f994 },
    { id: 'attention', label: localizedCopy.text_284b34e15f },
    { id: 'dirty', label: localizedCopy.workspaceFilterDirty },
    { id: 'unpushed', label: localizedCopy.text_05162ec10a },
    { id: 'history', label: localizedCopy.text_be78b20585 },
  ];
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: compact ? 4 : 6 }}>
        <FilterInput
          colors={colors}
          label={localizedCopy.workspaceSearchPlaceholder}
          testID="workspace-picker-search"
          placeholder={compact && (touch || wrapMode) ? (zh ? '搜索' : 'Search') : localizedCopy.workspaceSearchPlaceholder}
          clearLabel={localizedCopy.workspaceSearchClear}
          focusOnOpen
          value={search}
          onChange={setSearch}
          onSubmit={onSubmit}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={localizedCopy.creatorFilter}
          accessibilityState={{ selected: !!selectedCreator, expanded: creatorPickerOpen }}
          aria-pressed={!!selectedCreator}
          aria-expanded={creatorPickerOpen}
          ref={controlTitle(creatorTitle)}
          onLongPress={touch && compact ? () => toast.show(creatorTitle) : undefined}
          onPress={() => setCreatorPickerOpen((value) => !value)}
          style={({ hovered, pressed }: any) => [
            styles.filterButton,
            { minHeight: touch ? 44 : 32, minWidth: touch ? 44 : 32, justifyContent: 'center' },
            (hovered || pressed) && styles.rowHover,
            (selectedCreator || creatorPickerOpen) && styles.filterButtonActive,
          ]}
        >
          <Icon name="MessageSquare" size={15} color={selectedCreator ? tones.blue : colors.foregroundMuted} />
          {!compact && (
            <Text style={[styles.filterButtonText, selectedCreator && styles.filterButtonTextActive]}>
              {localizedCopy.creatorFilter}
            </Text>
          )}
          {!compact && (
            <Icon name={creatorPickerOpen ? 'ChevronUp' : 'ChevronDown'} size={12} color={colors.foregroundMuted} />
          )}
        </Pressable>
        {!wrapMode && modeControl}
        {onBatch && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={batchLabel}
            ref={controlTitle(batchLabel)}
            onLongPress={touch && compact ? () => toast.show(batchLabel) : undefined}
            aria-pressed={batchMode}
            onPress={onBatch}
            style={({ hovered, pressed }: any) => [
              styles.filterButton,
              { minHeight: touch ? 44 : 32, minWidth: touch ? 44 : 32, justifyContent: 'center' },
              (hovered || pressed) && styles.rowHover,
              batchMode && styles.filterButtonActive,
            ]}
          >
            {compact ? (
              <Icon
                name={batchMode ? 'X' : 'SquareCheck'}
                size={16}
                color={batchMode ? tones.blue : colors.foregroundMuted}
              />
            ) : (
              <Text style={[styles.filterButtonText, batchMode && styles.filterButtonTextActive]}>{batchLabel}</Text>
            )}
          </Pressable>
        )}
      </View>
      {(currentCreator || selectedCreator) && (
        <View style={[styles.filterRow, { marginTop: 6 }]}>
          {currentCreator && (
            <Pressable
              testID="workspace-same-creator"
              accessibilityRole="button"
              accessibilityLabel={localizedCopy.sameCreatorSession + ' · ' + sameCreatorCount}
              accessibilityState={{ selected: sameCreatorActive }}
              aria-pressed={sameCreatorActive}
              onPress={() => {
                setCreatorFilter(sameCreatorActive ? null : currentCreator);
                setCreatorPickerOpen(false);
              }}
              style={[styles.filterButton, sameCreatorActive && styles.filterButtonActive]}
            >
              <Text style={[styles.filterButtonText, sameCreatorActive && styles.filterButtonTextActive]}>
                {localizedCopy.sameCreatorSession} · {sameCreatorCount}
              </Text>
            </Pressable>
          )}
          {selectedCreator && !sameCreatorActive && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={zh ? '清除创建会话筛选' : 'Clear creator filter'}
              onPress={() => {
                setCreatorFilter(null);
                setCreatorPickerOpen(false);
              }}
              style={[styles.filterButton, styles.filterButtonActive, { flexShrink: 1, maxWidth: '100%' }]}
            >
              <Text numberOfLines={1} style={[styles.filterButtonText, styles.filterButtonTextActive, { flexShrink: 1 }]}>
                {creatorTitle}
              </Text>
              <Icon name="X" size={13} color={tones.blue} />
            </Pressable>
          )}
        </View>
      )}
      {creatorPickerOpen ? (
        <View style={{ marginTop: 6, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 6 }}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setCreatorFilter(null);
              setCreatorPickerOpen(false);
            }}
            style={styles.layoutMenuItem}
          >
            <Text style={styles.filterButtonText}>{localizedCopy.allCreatorSessions}</Text>
          </Pressable>
          <FlatList
            style={{ maxHeight: 160 }}
            data={creators}
            keyExtractor={(item) => item.agentId}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item }) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: item.agentId === selectedCreator }}
                onPress={() => {
                  setCreatorFilter(item.agentId);
                  setCreatorPickerOpen(false);
                }}
                style={styles.layoutMenuItem}
              >
                <Text numberOfLines={2} style={styles.filterButtonText}>
                  {creatorLabel(item.agentId)} ({item.count})
                </Text>
              </Pressable>
            )}
            ListEmptyComponent={<Text style={styles.layoutMenuHint}>{localizedCopy.noCreatorSessions}</Text>}
          />
        </View>
      ) : null}
      <View
        style={[
          styles.filterRow,
          { gap: 2, marginTop: 5, marginBottom: 4, justifyContent: compact && zh ? 'space-between' : 'flex-start' },
        ]}
      >
        {filters.map((item) => {
          const active = filter === item.id;
          const unknown = !counts[item.id] && pending[item.id] > 0;
          const count = unknown ? '—' : String(counts[item.id]);
          const hint = unknown ? (zh ? '待核对' : 'Unchecked') : count;
          return (
            <Pressable
              key={item.id}
              testID={'workspace-filter-' + item.id}
              accessibilityRole="button"
              accessibilityLabel={item.label + (ready ? ' ' + hint : '')}
              accessibilityState={{ selected: active }}
              aria-pressed={active}
              onPress={() => onFilter(item.id)}
              style={({ hovered, pressed, focused }: any) => ({
                minHeight: touch ? 44 : 30,
                flexDirection: 'row',
                gap: 4,
                paddingHorizontal: compact ? 5 : 9,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 5,
                backgroundColor: active ? tones.selected : hovered || pressed || focused ? tones.hover : 'transparent',
              })}
            >
              <Text style={[styles.filterButtonText, active && styles.filterButtonTextActive]}>{item.label}</Text>
              {ready && <Text style={[styles.filterCount, active && styles.filterCountActive]}>{count}</Text>}
            </Pressable>
          );
        })}
        {wrapMode && modeControl}
      </View>
    </>
  );
}
