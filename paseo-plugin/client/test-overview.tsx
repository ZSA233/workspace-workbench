import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRpc, type PluginButtonContentProps } from '@getpaseo/plugin/client';
import { observerQuery } from '../shared/observer';
import type { TestObservation, TestRun } from '../shared/test-observation';
import { Icon } from './native-components';
import { workbenchTones } from './theme';
import { latestRun, openTests, overviewLabel, runTone, targetTitle, timestamp } from './test-observation';

export function TestOverview({ project, workspace, instance, props, zh, open }: {
  project: string; workspace: string; instance: string; props: PluginButtonContentProps; zh: boolean; open(): void;
}) {
  const query = useRpc(observerQuery);
  const [run, set] = useState<TestRun>();
  useEffect(() => {
    let active = true;
    void query({ projectConfig: project, method: 'workspace.tests',
      params: { workspaceId: workspace, instanceKey: instance, compact: true } }).then(result => {
      const data = result.result as TestObservation | undefined;
      if (active && result.ok && data?.workspaceId === workspace && data.instanceKey === instance) set(latestRun(data.sources));
    }).catch(() => {}); // Absent providers and older backends leave the existing capsule unchanged.
    return () => { active = false; };
  }, [project, workspace, instance, query]);
  if (!run) return null;
  const c = props.theme.colors;
  const title = zh ? '最近运行' : 'Latest run';
  const tones = workbenchTones(c);
  const tone = runTone(run);
  const color = { bad: tones.bad, good: tones.good, skipped: c.foregroundMuted, pending: c.foregroundMuted, exit: tones.blue }[tone];
  return <Pressable accessibilityRole="button" testID="workbench-test-overview"
    accessibilityLabel={zh ? '查看工作区测试' : 'View workspace tests'} onPress={() => {
      openTests({ host: props.host.id, agent: props.context==='agent' && props.layout.platform!=='web' ? props.agentId : undefined, native: props.workspaceId, project, instance });
      open();
    }} style={({ hovered, pressed }: any) => ({ borderTopWidth: 1, borderTopColor: c.border,
      paddingTop: 8, gap: 3, backgroundColor: hovered || pressed ? tones.hover : undefined })}>
    <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'space-between' }}>
      <Text style={{ fontSize: 12, color: c.foregroundMuted }}>{title} · {timestamp(run.startedAt).slice(5, 16)}</Text>
      <View style={{ flexDirection: 'row', gap: 3, alignItems: 'center', flexShrink: 1 }}>
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, fontWeight: '500', color, fontVariant: ['tabular-nums'] }}>
          {overviewLabel(run, zh)}
        </Text>
        <Icon name="ChevronRight" size={13} color={c.foregroundMuted}/>
      </View>
    </View>
    <Text numberOfLines={1} style={{ fontSize: 12, color: c.foreground }}>{!run.finishedAt && (zh ? '未见结束 · ' : 'No finish recorded · ')}{targetTitle(run)}</Text>
  </Pressable>;
}
