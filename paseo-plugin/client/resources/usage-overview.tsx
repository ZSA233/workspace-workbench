import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRpc, type PluginButtonContentProps } from '@getpaseo/plugin/client';
import { usageRpc, compact, type UsageResult } from '../../shared/usage';
import { range, zone, openUsage, type UsageLink } from './usage-range';
import { Icon } from '../native-components';
import { QuotaRing, quotaValue, shortWindow } from './usage-visuals';
export function UsageOverview({
  project,
  workspace,
  props,
  open,
  zh,
}: {
  project: string;
  workspace: string;
  props: PluginButtonContentProps;
  open: () => void;
  zh: boolean;
}) {
  const rpc = useRpc(usageRpc),
    agent = props.context === 'agent' ? props.agentId : undefined;
  const [data, set] = useState<UsageResult>();
  useEffect(() => {
    let active = true;
    void rpc({
      projectConfig: project,
      action: 'overview',
      agentId: agent,
      workspaceId: workspace,
      ...range('今天'),
      zone: zone(),
    })
      .then((r) => {
        if (active) set(r);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [rpc, project, workspace, agent]);
  const c = props.theme.colors;
  const quotas =
    data?.quotas.filter(
      (q) => q.provider === 'codex' && q.remaining != null && q.unit === '%' && (!q.reset || q.reset > Date.now()),
    ) || [];
  const accountCount = new Set(quotas.map((q) => q.account)).size;
  const q = accountCount === 1 ? quotas.find((v) => v.key.endsWith(':weekly')) || quotas[0] : undefined;
  const go = (kind: UsageLink['kind'], label: string, key?: string) => {
    if (!key) return;
    openUsage({
      host: props.host.id,
      native: props.workspaceId,
      workspaceId: workspace,
      agent,
      project,
      key,
      kind,
      label,
    });
    open();
  };
  const stat = (kind: 'workspace' | 'session', label: string, value: number | null | undefined, key?: string) => (
    <Pressable
      accessibilityRole="button"
      disabled={!key}
      onPress={() => go(kind, label, key)}
      style={{ flex: 1, minHeight: 52, gap: 4, justifyContent: 'center' }}
    >
      <Text style={{ fontSize: 12, color: c.foregroundMuted }}>{label}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        <Text numberOfLines={1} style={{ fontSize: 19, fontWeight: '600', color: c.foreground, flexShrink: 1 }}>
          {compact(value)}
        </Text>
        {key && <Icon name="ChevronRight" size={13} color={c.foregroundMuted} />}
      </View>
    </Pressable>
  );
  const label = q ? 'Codex · ' + (zh ? shortWindow(q) + '剩余' : q.label + ' left') : 'Codex';
  return (
    <View style={{ borderBottomColor: c.border, borderBottomWidth: 1, paddingBottom: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        {stat('session', zh ? '当前会话 · 累计' : 'Session · lifetime', data?.session, data?.sessionKey)}
        <View style={{ height: 32, width: 1, backgroundColor: c.border }} />
        {stat('workspace', zh ? 'Workspace · 今日' : 'Workspace · today', data?.workspace, data?.workspaceKey)}
      </View>
      <Pressable
        accessibilityRole="button"
        disabled={!quotas.length}
        onPress={() => go('quota', label, q?.key || quotas[0]?.key)}
        style={{ flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 8 }}
      >
        {q && <QuotaRing theme={props.theme} size={22} value={q.remaining!} />}
        <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 12 }}>{label}</Text>
        <Text style={{ color: c.foreground, fontSize: 14, fontWeight: '600' }}>
          {q ? quotaValue(q, Date.now()) : accountCount > 1 ? (zh ? '多个账号' : 'Accounts') : '—'}
        </Text>
        {!!quotas.length && <Icon name="ChevronRight" color={c.foregroundMuted} size={14} />}
      </Pressable>
      {!!(data?.pending || data?.errors || data?.quotaStatus === 'error' || q?.status === 'stale') && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
          <Icon name="CircleAlert" color={c.statusWarning} size={13} />
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
            {data?.quotaStatus === 'error' || q?.status === 'stale'
              ? zh
                ? '上次记录'
                : 'Cached'
              : zh
                ? '部分记录'
                : 'Partial coverage'}
          </Text>
        </View>
      )}
    </View>
  );
}
