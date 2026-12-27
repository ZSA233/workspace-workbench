import { serviceEndpointKind } from '../shared/service-endpoint';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRpc } from '@getpaseo/plugin/client';
import { observerQuery } from '../shared/observer';
import type { WorkflowSettings } from '../shared/workspace-usage';
import { mcpStatusQuery } from '../shared/diagnostics';
import { View } from 'react-native';
import { SkillHeader } from './components/skill-rows';
import { SectionTabs } from './components/section-tabs';
import { Button, Field, Label, Row, Toggle, useColors } from './extensions/project-communications/ui';
import { Icon, ScrollView } from './native-components';
import type { TopicsClient } from './use-topics';
import { CommunicationsSkillsPanel } from './communications-skills-panel';
import { WorkspaceSkillsPanel } from './workspace-skills-panel';

type Props = {
  projectConfig: string;
  client: TopicsClient;
  foreground: boolean;
  locale: string;
  workflowRevision: number;
  onManageSources(): void;
};

export function ToolsAndSkillsPage({ projectConfig, client, foreground, locale, workflowRevision, onManageSources }: Props) {
  const colors=useColors();
  const [page, setPage] = useState<'skills' | 'mcp'>('skills');
  const status = useRpc(mcpStatusQuery);
  const gateway = useQuery({
    queryKey: ['workbench-mcp-status', projectConfig],
    queryFn: () => status({ projectConfig }),
    enabled: foreground && page === 'mcp',
    refetchOnWindowFocus: false,
  });
  return <View style={{ flex: 1, minHeight: 0 }} testID="tools-and-skills-page">
    <SectionTabs<'skills'|'mcp'> label="工具与技能" colors={colors} value={page} onChange={setPage}
      items={[['skills','Skills'],['mcp','MCP']]}/>
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16 }}>
      {page === 'skills' ? <>
        <WorkspaceSkillsPanel projectConfig={projectConfig} foreground={foreground} connectionRevision={client.connection?.revision} />
        {client.connection?.hasToken ? <CommunicationsSkillsPanel key={client.connection.revision} projectConfig={projectConfig}
          connectionRevision={client.connection.revision} foreground={foreground} /> : null}
      </> : <View style={{gap:9}}>
        <SkillHeader title="Workspace Workbench"/>
        <Label muted>{locale === 'zh-CN' ? '原生会话由 Workbench 自动接入一个 HTTP MCP。' : 'Workbench supplies one HTTP MCP connection per native session.'}</Label>
        <Row>
          <View style={{ flex: 1, flexDirection: 'row', alignItems:'center', gap: 8 }}>
            <Icon name={gateway.isFetching ? 'Clock' : gateway.data?.state === 'ready' ? 'CircleCheck' : 'CircleAlert'} size={16}
              color={gateway.isFetching ? colors.foregroundMuted : gateway.data?.state === 'ready' ? colors.statusSuccess : colors.statusWarning}/>
            <Label muted>{gateway.isFetching ? '检测中…' : gateway.data?.state === 'ready' ? '网关就绪' : '网关暂不可用'}</Label></View>
          <Button disabled={gateway.isFetching} onPress={() => void gateway.refetch()}>检测网关</Button>
        </Row>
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
    {settings.data ? <Toggle label="开发流程引导" checked={settings.data.enabled}
      disabled={settings.isFetching || change.isPending} onChange={value => change.mutate(value)} /> : null}
    {settings.error || change.error ? <Label warning>{(change.error || settings.error)?.message}</Label> : null}
  </>;
}

function CommunicationsSource({ client, onManageSources }: { client: TopicsClient; onManageSources?: () => void }) {
  const [endpoint, setEndpoint] = useState(client.connection?.connection.endpoint ?? '');
  const [token, setToken] = useState('');
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const connection = client.connection;
  async function run(operation: () => Promise<string>) {
    setBusy(true);
    setFeedback('');
    try { setFeedback(await operation()); }
    catch (error) { setFeedback(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  const c=useColors();
  return <View style={{gap:8,paddingTop:12,borderTopWidth:1,borderColor:c.border}}>
    {connection?.hasToken ? <Row>
      <Icon name="Link" size={17} color={c.foregroundMuted}/>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Label strong>Communications</Label>
        <Label muted>{connection.connection.endpoint}</Label>
      </View>
      <Button variant="outline" disabled={busy} onPress={() => void run(async () => {
        const status = await client.checkConnection();
        if (!status.connected) throw Error(status.detail || '连接失败');
        return '连接正常';
      })}>检测连接</Button>
    </Row> : connection ? <>
      <Label strong>Communications</Label>
      <Field label="服务地址" value={endpoint} onChange={setEndpoint} />
      {serviceEndpointKind(endpoint.trim())==='lan' ? <Label warning>HTTP 会明文传输令牌和资料，仅在可信局域网使用。</Label> : null}
      <Field label="API Token" secret value={token} onChange={setToken} />
      <Row><Button variant="primary" disabled={busy || !endpoint.trim() || !token.trim()}
        onPress={() => void run(async () => {
          await client.updateConnection({ ...connection.connection, endpoint: endpoint.trim() }, connection.revision, token.trim());
          return '连接已保存';
        })}>保存连接</Button></Row>
    </> : <Label muted>{client.refreshing ? '读取连接…' : client.error || '连接状态暂不可用'}</Label>}
    {onManageSources ? <Row><Button onPress={onManageSources}>管理来源</Button></Row> : null}
    {feedback ? <Label>{feedback}</Label> : null}
  </View>;
}
