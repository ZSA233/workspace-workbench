import { controlTitle } from './control-title';
import { Pressable, Text, View } from 'react-native';
import { useWorkbenchCopy, useWorkbenchLocale } from '../i18n';
import { touchInput } from '../input-mode';
import { Icon, useToast } from '../native-components';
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

export function WorkspaceViewMode({
  value,
  onChange,
  theme,
  compact,
}: {
  value: Mode;
  onChange(mode: Mode): void;
  theme: Parameters<typeof makeStyles>[0];
  compact: boolean;
}) {
  const zh = useWorkbenchLocale() === 'zh-CN';
  const touch = touchInput();
  const toggleTree = compact && touch;
  const modes: Mode[] = toggleTree ? ['tree'] : ['list', 'tree'];
  const toast = useToast();
  const tones = workbenchTones(theme.colors);
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        borderRadius: 6,
        backgroundColor: toggleTree ? 'transparent' : theme.colors.surface0,
      }}
    >
      {modes.map((mode) => {
        const active = value === mode;
        const label = mode === 'list' ? (zh ? '列表' : 'List') : zh ? '层级' : 'Tree';
        const order =
          mode === 'list'
            ? zh
              ? '待核对优先 · 最近改动 ↓'
              : 'Unchecked first · Recent changes ↓'
            : zh
              ? '按组待核对 · 最近改动 ↓'
              : 'Attention in group · Recent changes ↓';
        const hint = toggleTree && active ? (zh ? '切换到列表' : 'Switch to list') : order;
        const color = active ? tones.blue : theme.colors.foregroundMuted;
        return (
          <Pressable
            key={mode}
            testID={'workspace-view-' + mode}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityHint={hint}
            accessibilityState={{ selected: active }}
            aria-pressed={active}
            ref={controlTitle(label + ' · ' + hint)}
            onLongPress={toggleTree ? () => toast.show(label + ' · ' + hint) : undefined}
            onPress={() => onChange(toggleTree && active ? 'list' : mode)}
            style={({ hovered, pressed, focused }: any) => ({
              minWidth: touch ? 44 : compact ? 30 : 42,
              minHeight: touch ? 44 : 32,
              borderRadius: toggleTree ? 6 : 5,
              borderWidth: toggleTree ? 1 : 0,
              borderColor: active ? tones.blue : tones.line,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: active ? tones.selected : hovered || pressed || focused ? tones.hover : 'transparent',
            })}
          >
            {compact ? (
              <Icon name={mode === 'list' ? 'List' : 'FolderTree'} size={16} color={color} />
            ) : (
              <Text style={{ fontSize: 12, fontWeight: '500', color }}>{label}</Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

export function WorkspaceListHeader({
  scope,
  checks,
  shown,
  ready,
  theme,
  styles,
}: Pick<Common, 'checks' | 'scope' | 'styles'> & {
  shown: number;
  ready: boolean;
  theme: Parameters<typeof makeStyles>[0];
}) {
  const strings = useWorkbenchCopy();
  if (!ready || !scope?.targets.length) return null;
  return (
    <View style={styles.selectorListHeader}>
      <StatusCheckControl
        count={scope.targets.length}
        unavailable={shown ? scope.unavailable : 0}
        checks={checks}
        onPress={checks.progress?.running ? checks.cancel : () => void checks.verify(scope.targets)}
        theme={theme}
      />
      <Text testID="workspace-results-count" style={styles.selectorListCount}>
        {shown + strings.text_42099b4af0 + scope.total}
      </Text>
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
        ref={controlTitle(label)}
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
