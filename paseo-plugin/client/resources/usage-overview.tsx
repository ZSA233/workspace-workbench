import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRpc, type PluginButtonContentProps } from '@getpaseo/plugin/client';
import { usageRpc, compact, type UsageResult } from '../../shared/usage';
import { range, zone, stamp, openUsage, type UsageLink } from './usage-range';
import { observerAccent } from '../theme';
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
  const c = props.theme.colors,
    accent = observerAccent(props.theme);
  const quotas =
    data?.quotas.filter(
      (q) => q.provider === 'codex' && q.remaining != null && q.unit === '%' && (!q.reset || q.reset > Date.now()),
    ) || [];
  const accountCount = new Set(quotas.map((q) => q.account)).size;
  const q = accountCount === 1 ? quotas.find((v) => v.key.endsWith(':weekly')) || quotas[0] : undefined;
  const row = (kind: UsageLink['kind'], label: string, value: string, key?: string) => (
    <Pressable
      accessibilityRole="button"
      disabled={!key}
      onPress={() => {
        if (!key) return;
        openUsage({ host: props.host.id, native: props.workspaceId, agent, project, key, kind, label });
        open();
      }}
      style={{ minHeight: 30, alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}
    >
      <Text style={{ color: c.foreground, fontSize: 13, flexShrink: 1 }}>{label}</Text>
      <Text style={{ color: key ? accent : c.foregroundMuted, fontWeight: '600', fontSize: 14 }}>
        {value}
        {key ? '  ›' : ''}
      </Text>
    </Pressable>
  );
  return (
    <View style={{ paddingBottom: 8, borderBottomColor: c.border, borderBottomWidth: 1 }}>
      {row('session', zh ? '当前会话 · 累计' : 'Session · lifetime', compact(data?.session), data?.sessionKey)}
      {row('workspace', zh ? 'Workspace · 今日' : 'Workspace · today', compact(data?.workspace), data?.workspaceKey)}
      {row(
        'quota',
        q ? 'Codex · ' + q.label + (zh ? '剩余' : ' left') : 'Codex',
        q ? q.remaining + '%' : accountCount > 1 ? (zh ? '多个账号' : 'Accounts') : '—',
        q?.key || quotas[0]?.key,
      )}
      {q && (
        <>
          <View style={{ height: 5, backgroundColor: c.surface2, borderRadius: 4, marginVertical: 4 }}>
            <View
              style={{
                width: `${Math.max(0, Math.min(100, q.remaining!))}%`,
                backgroundColor: accent,
                height: 5,
                borderRadius: 4,
              }}
            />
          </View>
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
            {q.reset ? stamp(q.reset) + (zh ? ' 重置' : ' reset') : ''}
            {data?.quotaStatus === 'error' ? ' · ' + (zh ? '上次记录' : 'cached') : ''}
          </Text>
        </>
      )}
      {!!(data?.errors || data?.pending) && (
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
          {zh ? '部分记录 · 正在核对' : 'Partial coverage'}
        </Text>
      )}
    </View>
  );
}
