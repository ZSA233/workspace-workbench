import { Platform, Pressable, Text, View } from 'react-native';
import { useWorkbenchCopy, useWorkbenchLocale } from '../i18n';
import { touchInput } from '../input-mode';
import { Icon } from '../native-components';
import { workbenchTones } from '../theme';
import type { useWorkspaceChecks } from '../use-workspace-checks';
import type { workspaceCheckScope } from '../workspace-filter';
import type { makeStyles } from './ui';

type Mode = 'list' | 'tree';
type Common = {
  checks: ReturnType<typeof useWorkspaceChecks>;
  scope: ReturnType<typeof workspaceCheckScope>;
  pending: number;
  styles: ReturnType<typeof makeStyles>;
};

export function WorkspaceListEmpty({ checks, scope, pending, fallback, styles }: Common & { fallback: string }) {
  const zh = useWorkbenchLocale() === 'zh-CN';
  const text = () => {
    if (checks.progress?.running) return zh ? '核对中…' : 'Checking…';
    if (checks.progress?.errors) return zh ? '部分状态未确认' : 'Some checks failed';
    const unknown = scope?.pending ?? pending;
    if (unknown) return zh ? `${unknown} 个工作区待核对` : `${unknown} unchecked`;
    const n = scope?.unavailable;
    if (n) return zh ? `${n} 个工作区无可用上游` : `${n} without an upstream`;
    if (scope?.total) return zh ? '没有匹配项' : 'No matching workspaces';
    return fallback;
  };
  return <Text style={styles.emptyText}>{text()}</Text>;
}

export function WorkspaceListHeader({
  viewMode,
  onViewMode,
  scope,
  checks,
  pending,
  shown,
  total,
  ready,
  theme,
  styles,
}: Common & {
  viewMode: Mode;
  onViewMode?(mode: Mode): void;
  shown: number;
  total: number;
  ready: boolean;
  theme: Parameters<typeof makeStyles>[0];
}) {
  const zh = useWorkbenchLocale() === 'zh-CN';
  const localizedCopy = useWorkbenchCopy();
  const touch = touchInput();
  const tones = workbenchTones(theme.colors);
  const order =
    viewMode === 'list'
      ? zh
        ? '待核对优先 · 最近改动 ↓'
        : 'Unchecked first · Recent changes ↓'
      : zh
        ? '按组待核对 · 最近改动 ↓'
        : 'Attention in group · Recent changes ↓';
  const sortLabel = pending ? (zh ? pending + ' 个待核对' : pending + ' unchecked') : order;
  const targetCount = scope?.total ?? total;
  return (
    <View style={styles.selectorListHeader}>
      {onViewMode && (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 2,
            backgroundColor: theme.colors.surface0,
            borderRadius: 5,
            padding: 2,
          }}
        >
          {(['list', 'tree'] as const).map((mode) => {
            const active = mode === viewMode;
            return (
              <Pressable
                key={mode}
                testID={'workspace-view-' + mode}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                aria-pressed={active}
                onPress={() => onViewMode(mode)}
                style={{
                  minHeight: touch ? 40 : 25,
                  paddingHorizontal: 8,
                  borderRadius: 4,
                  justifyContent: 'center',
                  backgroundColor: active ? tones.selected : 'transparent',
                }}
              >
                <Text style={[styles.filterButtonText, active && styles.filterButtonTextActive]}>
                  {mode === 'list' ? (zh ? '列表' : 'List') : zh ? '层级' : 'Tree'}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}
      {scope?.targets.length ? (
        <StatusCheckControl
          count={scope.targets.length}
          unavailable={shown ? scope.unavailable : 0}
          checks={checks}
          onPress={checks.progress?.running ? checks.cancel : () => void checks.verify(scope.targets)}
          theme={theme}
        />
      ) : (
        <Text
          numberOfLines={1}
          style={[styles.selectorListLabel, { flex: 1, minWidth: 0, fontSize: 11 }]}
          {...(Platform.OS === 'web' ? { title: sortLabel } : {})}
        >
          {sortLabel}
        </Text>
      )}
      {ready && (
        <Text testID="workspace-results-count" style={styles.selectorListCount}>
          {shown + localizedCopy.text_42099b4af0 + targetCount}
        </Text>
      )}
    </View>
  );
}

function StatusCheckControl({
  count,
  unavailable,
  checks: { progress },
  onPress,
  theme,
}: {
  count: number;
  unavailable: number;
  checks: ReturnType<typeof useWorkspaceChecks>;
  onPress(): void;
  theme: Parameters<typeof makeStyles>[0];
}) {
  const zh = useWorkbenchLocale() === 'zh-CN';
  const tones = workbenchTones(theme.colors);
  const pending = progress?.running;
  const failed = !pending && !!progress?.errors;
  const action = pending ? (zh ? '停止' : 'Stop') : failed ? (zh ? '重试' : 'Retry') : zh ? '核对' : 'Check';
  const summary = pending
    ? `${progress.completed}/${progress.total}`
    : failed
      ? zh
        ? '核对失败'
        : 'Failed'
      : unavailable > 0
        ? zh
          ? `无上游 ${unavailable}`
          : `No upstream ${unavailable}`
        : zh
          ? `${count} 项`
          : String(count);
  const label = zh ? `${action}工作区状态 · ${count} 项` : `${action} workspace status · ${count}`;
  const color = failed ? tones.warn : tones.blue;
  return (
    <View style={{ flex: 1, minWidth: 0, alignItems: 'flex-start' }}>
      <Pressable
        testID="workspace-check-status"
        accessibilityRole="button"
        accessibilityLabel={label}
        {...(Platform.OS === 'web' ? { title: label } : {})}
        onPress={onPress}
        style={({ hovered, pressed, focused }: any) => ({
          flexDirection: 'row',
          gap: 5,
          alignItems: 'center',
          maxWidth: '100%',
          minHeight: touchInput() ? 44 : 29,
          paddingHorizontal: 5,
          borderRadius: 5,
          backgroundColor: hovered || pressed || focused ? tones.hover : 'transparent',
        })}
      >
        <Icon name={pending ? 'X' : 'RefreshCw'} size={14} color={color} />
        <Text style={{ fontSize: 12, fontWeight: '500', color }}>{action}</Text>
        <Text
          numberOfLines={1}
          style={{ fontSize: 11, color: theme.colors.foregroundMuted, flexShrink: 1, fontVariant: ['tabular-nums'] }}
        >
          {summary}
        </Text>
      </Pressable>
    </View>
  );
}
