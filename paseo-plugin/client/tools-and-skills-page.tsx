import { serviceEndpointKind } from '../shared/service-endpoint';
import { useLayoutEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRpc } from '@getpaseo/plugin/client';
import { observerQuery } from '../shared/observer';
import type { WorkflowSettings } from '../shared/workspace-usage';
import { mcpStatusQuery } from '../shared/diagnostics';
import { View, type ScrollView as NativeScrollView } from 'react-native';
import { SkillHeader } from './components/skill-rows';
import { SectionTabs } from './components/section-tabs';
import { Button, Field, Label, Row, Toggle, useColors } from './extensions/project-communications/ui';
import { Icon, ScrollView } from './native-components';
import type { TopicsClient } from './use-topics';
import { CommunicationsSkillsPanel } from './communications-skills-panel';
import { WorkspaceSkillsPanel } from './workspace-skills-panel';

type Props = {
  width: number;
  projectConfig: string;
  client: TopicsClient;
  foreground: boolean;
  locale: string;
  workflowRevision: number;
  onManageSources(): void;
};

export function ToolsAndSkillsPage({ width, projectConfig, client, foreground, locale, workflowRevision, onManageSources }: Props) {
  const colors=useColors();
  const [page, setPage] = useState<'skills' | 'mcp'>('skills');
  const scroll = useRef<NativeScrollView>(null);
  useLayoutEffect(() => { scroll.current?.scrollTo({ y: 0, animated: false }); }, [page]);
  const status = useRpc(mcpStatusQuery);
  const gateway = useQuery({
    queryKey: ['workbench-mcp-status', projectConfig],
    queryFn: () => status({ projectConfig }),
    enabled: foreground && page === 'mcp',
    refetchOnWindowFocus: false,
  });
  const ready = !gateway.isError && gateway.data?.state === 'ready';
  return <View style={{ flex: 1, minHeight: 0 }} testID="tools-and-skills-page">
    <SectionTabs<'skills'|'mcp'> label="工具与技能" colors={colors} value={page} onChange={setPage}
      items={[['skills','Skills'],['mcp','MCP']]}/>
    <ScrollView ref={scroll} style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16 }}>
      {page === 'skills' ? <>
        <WorkspaceSkillsPanel narrow={width < 632} projectConfig={projectConfig} foreground={foreground} connectionRevision={client.connection?.revision} />
        {client.connection?.hasToken ? <CommunicationsSkillsPanel key={client.connection.revision} projectConfig={projectConfig}
          connectionRevision={client.connection.revision} foreground={foreground} /> : null}
      </> : <View style={{gap:9}}>
        <SkillHeader title="Workspace Workbench">
          <Button variant="outline" disabled={gateway.isFetching} onPress={() => void gateway.refetch()}>检测网关</Button>
        </SkillHeader>
        <View style={{flexDirection:'row',paddingHorizontal:4,alignItems:'center',gap:9}}>
          <Icon name={gateway.isFetching ? 'Clock' : ready ? 'CircleCheck' : 'CircleAlert'} size={17}
            color={gateway.isFetching ? colors.foregroundMuted : ready ? colors.statusSuccess : colors.statusWarning}/>
          <View style={{ flex:1,minWidth:0 }}>
            <Label strong warning={!gateway.isFetching && !ready}>{gateway.isFetching ? '检测中…' : ready ? '网关就绪' : '网关暂不可用'}</Label>
            <Label muted>{locale === 'zh-CN' ? '每个原生会话自动接入 1 个 HTTP MCP' : 'One HTTP MCP connection per native session'}</Label>
          </View>
        </View>
        <WorkflowGuidance projectConfig={projectConfig} foreground={foreground} revision={workflowRevision} />
      </View>}
      <CommunicationsSource key={client.connection?.revision} client={client} onManageSources={page === 'mcp' ? onManageSources : undefined} />
    </ScrollView>
  </View>;
}

function WorkflowGuidance({ projectConfig, foreground, revision }: { projectConfig: string; foreground: boolean; revision: number }) {
  const rpc = useRpc(observerQuery);
  const cache = useQueryClient();
  const queryKey = ['workbench-mcp-workflow-guidance', projectConfig, revision];
  const settings = useQuery({
    queryKey,
    enabled: foreground,
    queryFn: async () => {
      const result = await rpc({ projectConfig, method: 'workflow.settings.get', params: {} });
      if (!result.ok) throw Error(result.error?.message || '读取开发流程设置失败');
      return result.result as WorkflowSettings;
    },
  });
  const change = useMutation({
    mutationFn: async (enabled: boolean) => {
      const current = settings.data;
      if (!current) throw Error('开发流程设置暂不可用');
      const result = await rpc({ projectConfig, method: 'workflow.settings.save',
        params: { revision: current.revision, testBranches: current.testBranches, enabled } });
      if (!result.ok) throw Error(result.error?.message || '保存开发流程设置失败');
      cache.setQueryData(queryKey, result.result as WorkflowSettings);
    },
    onError: () => { void settings.refetch(); },
  });
  return <>
    {settings.data ? <Toggle label="开发流程引导" labelFirst checked={settings.data.enabled}
      disabled={settings.isFetching || change.isPending} onChange={value => change.mutate(value)} /> : null}
    {settings.error || change.error ? <Label warning>{(change.error || settings.error)?.message}</Label> : null}
  </>;
}

function CommunicationsSource({ client, onManageSources }: { client: TopicsClient; onManageSources?: () => void }) {
  const [endpoint, setEndpoint] = useState(client.connection?.connection.endpoint ?? '');
  const [token, setToken] = useState('');
  const [feedback, setFeedback] = useState<{text:string;failed:boolean}>();
  const [busy, setBusy] = useState(false);
  const connection = client.connection;
  async function run(operation: () => Promise<string>) {
    setBusy(true);
    setFeedback(undefined);
    try { setFeedback({text:await operation(),failed:false}); }
    catch (error) { setFeedback({text:error instanceof Error ? error.message : String(error),failed:true}); }
    finally { setBusy(false); }
  }
  const c=useColors();
  return <View style={{gap:10,paddingTop:onManageSources ? 0 : 12,borderTopWidth:onManageSources ? 0 : 1,borderColor:c.border}}>
    {onManageSources && <SkillHeader title="Communications">
      <Button variant="link" onPress={onManageSources}>管理来源</Button>
    </SkillHeader>}
    {connection?.hasToken ? <Row>
      <Icon name="Link" size={17} color={c.foregroundMuted}/>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        {!onManageSources && <Label strong>Communications</Label>}
        <Label muted>{connection.connection.endpoint}</Label>
      </View>
      <Button variant="outline" label="检测连接" disabled={busy} onPress={() => void run(async () => {
        const status = await client.checkConnection();
        if (!status.connected) throw Error(status.detail || '连接失败');
        return '连接正常';
      })}>{busy ? '检测中…' : '检测连接'}</Button>
    </Row> : connection ? <>
      {!onManageSources && <Label strong>Communications</Label>}
      <Field label="服务地址" value={endpoint} onChange={setEndpoint} />
      {serviceEndpointKind(endpoint.trim())==='lan' ? <Label warning>HTTP 会明文传输令牌和资料，仅在可信局域网使用。</Label> : null}
      <Field label="API Token" secret value={token} onChange={setToken} />
      <Row><Button variant="primary" disabled={busy || !endpoint.trim() || !token.trim()}
        onPress={() => void run(async () => {
          await client.updateConnection({ ...connection.connection, endpoint: endpoint.trim() }, connection.revision, token.trim());
          return '连接已保存';
        })}>保存连接</Button></Row>
    </> : <Label muted>{client.refreshing ? '读取连接…' : client.error || '连接状态暂不可用'}</Label>}
    {feedback && <View accessibilityLiveRegion="polite" style={{flexDirection:'row',alignItems:'center',gap:8}}>
      <Icon name={feedback.failed?'CircleAlert':'CircleCheck'} color={feedback.failed?c.statusWarning:c.statusSuccess} size={16} />
      <Label warning={feedback.failed}>{feedback.text}</Label>
    </View>}
  </View>;
}
