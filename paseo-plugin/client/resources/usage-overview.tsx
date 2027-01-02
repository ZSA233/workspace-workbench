import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRpc, type PluginButtonContentProps } from '@getpaseo/plugin/client';
import { usageRpc, compact, type UsageResult } from '../../shared/usage';
import { range, zone, openUsage, type UsageLink } from './usage-range';
import { workbenchTones } from '../theme';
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
  const hasStats = data?.session != null || data?.workspace != null;
  const stat = (kind: 'workspace' | 'session', label: string, value: number | null | undefined, key?: string) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={!key}
      onPress={() => go(kind, label, key)}
      style={hasStats ? { flex: 1, minHeight: 52, gap: 4, justifyContent: 'center' } :
        {flex:1,minHeight:44,flexDirection:'row',gap:5,alignItems:'center'}}
    >
      <Text style={{ fontSize: 12, color: c.foregroundMuted, flexShrink:1 }}>{hasStats ? label : kind==='session' ?
        (zh?'会话累计':'Session') : (zh?'工作区今日':'Today')}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        <Text numberOfLines={1} style={{ fontSize: hasStats?19:13, fontWeight: '600', color: hasStats?c.foreground:c.foregroundMuted, flexShrink: 1 }}>
          {value != null ? compact(value) : data || failed ? '—' : '…'}
        </Text>
        {key && <Icon name="ChevronRight" size={13} color={c.foregroundMuted} />}
      </View>
    </Pressable>
  );
  const actions = {flexDirection:'row',alignItems:'center',justifyContent:'center',gap:7,
    flex:1,minHeight:44,borderRadius:10,backgroundColor:workbenchTones(c).hover} as const;
  const muted = {color:c.foregroundMuted,fontSize:12};
  return <View style={{gap:hasStats?10:4}}>
    {hasStats || data?.sessionKey || data?.workspaceKey ? <View style={{flexDirection:'row',alignItems:'center',gap:14}}>
      {stat('session', zh ? '当前会话 · 累计' : 'Session · lifetime', data?.session, data?.sessionKey)}
      {stat('workspace', zh ? 'Workspace · 今日' : 'Workspace · today', data?.workspace, data?.workspaceKey)}
    </View> : <View style={{flexDirection:'row',alignItems:'center',gap:7}}>
      <Icon name="Clock" size={14} color={c.foregroundMuted}/>
      <Text style={muted}>{failed ? (zh?'用量读取失败':'Usage unavailable') :
        data ? (zh?'暂无归属用量':'No attributed usage') : (zh?'用量读取中':'Loading usage')}</Text>
    </View>}
    {!!(data?.pending || data?.errors) && hasStats && <Text style={muted}>{zh?'部分记录':'Partial coverage'}</Text>}
    <View style={{flexDirection:'row',gap:8}}>
      <Pressable accessibilityRole="button" accessibilityLabel={zh?'用量详情 · 全部额度 →':'Usage details · All limits →'}
        onPress={()=>go('quota',zh?'全部额度':'All limits')} style={actions}>
        <Icon name="Activity" color={c.foreground}/><Text style={{color:c.foreground,fontSize:13}}>{zh?'用量详情':'Usage details'}</Text>
      </Pressable>
      {agent && props.layout.platform==='web' && <Pressable accessibilityRole="button" onPress={()=>open(agent)} style={actions}>
        <Icon name="MessageSquare" color={c.foreground}/><Text style={{color:c.foreground,fontSize:13}}>{zh?'会话视图':'Session view'}</Text>
      </Pressable>}
    </View>
  </View>;
}
