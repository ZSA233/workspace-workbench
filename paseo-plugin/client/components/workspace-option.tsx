import { ActivityIndicator, Platform, Pressable, Text, View } from 'react-native';
import { formatCopyFrom } from '../../shared/copy';
import { readWorkspaceLineage } from '../../shared/workspace-lineage';
import { useWorkbenchCopy, useWorkbenchLocale } from '../i18n';
import { formatCompactRelativeAge, type WorkspaceSummary } from '../model';
import { Icon } from '../native-components';
import { observerAccent } from '../theme';
import { isMainWorkspace, makeStyles, repositoryCountLabel, workspaceDisplayName } from './ui';

export function WorkspaceOption({
  workspace,
  rowHeight,
  selected,
  onSelect,
  onRemove,
  onRestore,
  onPermanentDelete,
  onInspect,
  busy,
  groupCount,
  space,
  checkbox = false,
  checked = false,
  selectionDisabled = false,
  theme,
  styles,
}: {
  rowHeight: number;
  workspace: WorkspaceSummary;
  selected: boolean;
  onSelect: (id: string) => void;
  onRemove?: (workspace: WorkspaceSummary) => void;
  onRestore?: (workspace: WorkspaceSummary) => void;
  onPermanentDelete?: (workspace: WorkspaceSummary) => void;
  onInspect?: (workspace: WorkspaceSummary) => void;
  busy: boolean;
  groupCount?: number;
  space?: { usage: string; relationship: string };
  checkbox?: boolean;
  checked?: boolean;
  selectionDisabled?: boolean;
  theme: Parameters<typeof makeStyles>[0];
  styles: ReturnType<typeof makeStyles>;
}) {
  const localizedCopy = useWorkbenchCopy();
  const action = (
    label: string,
    icon: string,
    run: (workspace: WorkspaceSummary) => void,
    color = theme.colors.foregroundMuted,
  ) => (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      {...(Platform.OS === 'web' ? { title: label } : {})}
      disabled={busy}
      onPress={() => run(workspace)}
      style={({ hovered, pressed, focused }: any) => [
        styles.workspaceOptionAction,
        (hovered || pressed || focused) && styles.rowHover,
        busy && { opacity: 0.5 },
      ]}
    >
      <Icon name={icon} size={15} color={color} />
    </Pressable>
  );
  const removed = workspace.state === 'removed';
  const zh = useWorkbenchLocale() === 'zh-CN';
  const pending = workspace.state === 'deletion_pending';
  const status = isMainWorkspace(workspace)
    ? ''
    : pending
      ? localizedCopy.workspaceStateDeletionPending
      : removed
        ? localizedCopy.workspaceStateRemoved
        : workspace.state === 'create_failed'
          ? localizedCopy.workspaceStateCreateFailed
          : workspace.dirty
            ? localizedCopy.workspaceStatusDirty
            : workspace.unpushed
              ? localizedCopy.workspaceStatusUnpushed
              : workspace.blockerCount > 0
                ? localizedCopy.workspaceStatusNeedsReview
                : workspace.state !== 'active'
                  ? workspace.state === 'removed'
                    ? localizedCopy.workspaceStateRemoved
                    : workspace.state
                  : '';
  const statusTone = isMainWorkspace(workspace)
    ? observerAccent(theme)
    : pending
      ? theme.colors.statusWarning
      : removed
        ? theme.colors.foregroundMuted
        : workspace.state === 'create_failed'
          ? theme.colors.statusDanger
          : workspace.dirty || workspace.unpushed || workspace.blockerCount > 0
            ? theme.colors.statusWarning
            : workspace.observationStale || workspace.dirty === null
              ? theme.colors.foregroundMuted
              : theme.colors.statusSuccess;
  const workspaceDates = [
    workspace.createdAt
      ? formatCopyFrom(localizedCopy, 'workspaceCreatedShort', [formatCompactRelativeAge(workspace.createdAt, localizedCopy)])
      : null,
    workspace.latestCommitAt
      ? formatCopyFrom(localizedCopy, 'workspaceCommitShort', [
          formatCompactRelativeAge(workspace.latestCommitAt, localizedCopy),
        ])
      : null,
  ].filter(Boolean);
  const source = readWorkspaceLineage(workspace.lineage)?.parent;
  const meta = [
    repositoryCountLabel(workspace.repositoryCount, localizedCopy),
    ...workspaceDates,
    source ? `${zh ? '来源' : 'Source'}: ${source.displayName || source.id}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <View
      testID={`workspace-option-${workspace.id}`}
      style={[styles.workspaceOption, { minHeight: rowHeight }, selected && styles.workspaceOptionActive]}
    >
      <Pressable
        accessibilityRole={checkbox ? 'checkbox' : 'button'}
        accessibilityState={checkbox ? { checked, disabled: selectionDisabled } : { selected }}
        {...(Platform.OS === 'web' ? (checkbox ? { 'aria-checked': checked } : { 'aria-current': selected }) : {})}
        disabled={selectionDisabled}
        onPress={() => onSelect(workspace.id)}
        {...(Platform.OS === 'web' ? { title: [workspaceDisplayName(workspace, localizedCopy), meta].join(' · ') } : {})}
        style={{ alignItems: 'center', alignSelf: 'stretch', flex: 1, flexDirection: 'row', gap: 7, minWidth: 0 }}
      >
        {checkbox ? (
          <Icon
            name={checked ? 'SquareCheck' : 'Square'}
            size={16}
            color={checked ? observerAccent(theme) : theme.colors.foregroundMuted}
          />
        ) : null}
        <View style={[styles.workspaceStatusDot, { backgroundColor: statusTone }]} />
        <View style={styles.workspaceOptionCopy}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
            <Text numberOfLines={1} style={[styles.workspaceOptionTitle, { flexShrink: 1 }]}>
              {workspaceDisplayName(workspace, localizedCopy)}
            </Text>
            {groupCount ? <Text style={styles.selectorListCount}>{groupCount}</Text> : null}
          </View>
          <Text numberOfLines={1} style={styles.workspaceOptionMeta}>
            {meta}
          </Text>
        </View>
        {status && status !== 'active' ? (
          <Text numberOfLines={1} style={[styles.workspaceOptionState, { color: statusTone }]}>
            {status}
          </Text>
        ) : null}
        {space && (
          <View style={{ maxWidth: 104, alignItems: 'flex-end' }}>
            <Text numberOfLines={1} style={styles.workspaceOptionMeta}>
              {space.usage}
            </Text>
            <Text numberOfLines={1} style={styles.workspaceOptionMeta}>
              {space.relationship}
            </Text>
          </View>
        )}
      </Pressable>
      {!checkbox && !isMainWorkspace(workspace) ? (
        <View accessibilityState={{ busy }} style={styles.workspaceOptionActions}>
          {busy ? <ActivityIndicator size="small" color={theme.colors.foregroundMuted} /> : null}
          {onInspect && action(localizedCopy.workspaceDeleteImpact, 'Info', onInspect)}
          {(pending || removed) &&
            onRestore &&
            action(localizedCopy.workspaceRestore, 'RotateCcw', onRestore, observerAccent(theme))}
          {!removed && !pending && onRemove && action(localizedCopy.workspaceDelete, 'CircleX', onRemove)}
          {removed &&
            onPermanentDelete &&
            action(localizedCopy.workspacePermanentDelete, 'CircleX', onPermanentDelete, theme.colors.statusDanger)}
        </View>
      ) : null}
    </View>
  );
}
