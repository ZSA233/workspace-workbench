import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRpc, type PluginButtonContentProps } from '@getpaseo/plugin/client';
import { usageRpc, compact, type UsageResult } from '../../shared/usage';
import { range, zone, openUsage, type UsageLink } from './usage-range';
import { Icon } from '../native-components';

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
  open: (agent?: string) => void;
  zh: boolean;
}) {
  const rpc = useRpc(usageRpc),
    agent = props.context === 'agent' ? props.agentId : undefined;
  const [data, set] = useState<UsageResult>();
  const [failed, fail] = useState(false);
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
      .catch(() => { if (active) fail(true); });
    return () => {
      active = false;
    };
  }, [rpc, project, workspace, agent]);
  const c = props.theme.colors;
  const go = (kind: UsageLink['kind'], label: string, key?: string) => {
    if (!key && kind !== 'quota') return;
    const targetAgent = kind === 'session' || props.layout.platform !== 'web' ? agent : undefined;
    openUsage({
      host: props.host.id,
      native: props.workspaceId,
      workspaceId: workspace,
      agent: targetAgent,
      project,
      key: key ?? '',
      kind,
      label,
    });
    open(targetAgent);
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
          {value != null ? compact(value) : data || failed ? '—' : '…'}
        </Text>
        {key && <Icon name="ChevronRight" size={13} color={c.foregroundMuted} />}
      </View>
    </Pressable>
  );
  return (
    <View style={{ borderBottomColor: c.border, borderBottomWidth: 1, paddingBottom: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        {stat('session', zh ? '当前会话 · 累计' : 'Session · lifetime', data?.session, data?.sessionKey)}
        <View style={{ height: 32, width: 1, backgroundColor: c.border }} />
        {stat('workspace', zh ? 'Workspace · 今日' : 'Workspace · today', data?.workspace, data?.workspaceKey)}
      </View>
      {(failed || (data && data.session==null && data.workspace==null)) && <Text style={{color:c.foregroundMuted,fontSize:12}}>
        {failed ? (zh?'用量读取失败':'Usage unavailable') : (zh?'用量等待归属':'Usage not attributed yet')}
      </Text>}
      <Pressable accessibilityRole="button" onPress={()=>go('quota', zh?'全部额度':'All limits')} style={{minHeight:36,justifyContent:'center'}}>
        <Text style={{color:c.foreground,fontSize:12}}>{zh?'用量详情 · 全部额度 →':'Usage details · All limits →'}</Text>
      </Pressable>
      {!!(data?.pending || data?.errors) && (data?.session!=null || data?.workspace!=null) && <Text style={{ color:c.foregroundMuted, fontSize:12 }}>
        {zh ? '部分记录' : 'Partial coverage'}
      </Text>}
    </View>
  );
}
