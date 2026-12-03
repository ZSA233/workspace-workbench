import { useCallback, useEffect, useRef, useState } from 'react';
import { useRpc, type PluginWorkspacePanelProps } from '@getpaseo/plugin/client';
import { Pressable, Text, View } from 'react-native';
import { workspaceIntegration, type IntegrationRecord, type IntegrationRequest } from '../shared/workspace-integration';
import type { WorkspaceSummary } from './model';
import { ScrollView } from './native-components';
import { Button, CommunicationsTheme, Dialog, Field, Label, Row, Section, Toggle, useColors } from './extensions/project-communications/ui';

type RecordView = IntegrationRecord & { running?: boolean };
type Props = {
  projectConfig: string; workspace: WorkspaceSummary; workspaces: WorkspaceSummary[]; enabled: boolean;
  agentId?: string; hostWorkspaceId?: string; theme: PluginWorkspacePanelProps['theme'];
  onClose(): void; onApplied(): void; onOpenSession?(id: string): void;
};
const states: Record<string, string> = { preparing: '正在准备', conflict: '冲突待处理', ready: '待核验并应用', applying: '正在应用', completed: '已完成', cancelled: '已取消', interrupted: '已暂停' };
export default function WorkspaceIntegrationDialog(props: Props) {
  return <CommunicationsTheme theme={props.theme}><Editor key={props.projectConfig + ':' + props.hostWorkspaceId + ':' + props.workspace.instanceKey} {...props}/></CommunicationsTheme>;
}
function Editor({ projectConfig, workspace, workspaces, enabled, agentId, hostWorkspaceId, onClose, onApplied, onOpenSession }: Props) {
  const rpc = useRpc(workspaceIntegration), c = useColors();
  const live = useRef(true), generation = useRef(0), requestId = useRef<string | undefined>(undefined);
  const [operations, setOperations] = useState<RecordView[]>([]), [operation, setOperation] = useState<RecordView>();
  const [selected, setSelected] = useState<string[]>([]), [registerOnly, setRegisterOnly] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [loading, setLoading] = useState(true);
  const [file, setFile] = useState<{ repositoryId: string; path: string; content: string; revision: string }>();
  const [history, setHistory] = useState<{ agentId: string; items: Array<{ type: string; text?: string }>; hasMore: boolean; nextCursor?: { epoch: string; seq: number } }>();
  const call = useCallback(async (input: Partial<IntegrationRequest> & { action: IntegrationRequest['action'] }) => {
    const response = await rpc({ projectConfig, agentId, hostWorkspaceId, limit: 20, ...input });
    if (!response.ok) throw Error(response.error?.message || '合并操作失败');
    return response.result as any;
  }, [rpc, projectConfig, agentId, hostWorkspaceId]);
  const accept = useCallback((value: RecordView) => {
    setOperation(value); setOperations(old => [value, ...old.filter(r => r.operationId !== value.operationId)]);
  }, []);
  useEffect(() => {
    live.current = true; let current = true;
    void call({ action: 'list', workspaceId: workspace.id }).then(value => { if (current) { setOperations(value.operations); setOperation(value.operations[0]); } }).catch(e => { if (current) setError(e.message); }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; live.current = false; generation.current++; };
  }, [call, workspace.id]);
  useEffect(() => {
    if (!operation?.running || busy) return;
    let current = true; const epoch = generation.current;
    const timer = setTimeout(() => { void call({ action: 'status', operationId: operation.operationId }).then(value => { if (current && epoch === generation.current) accept(value); }).catch(e => { if (current && epoch === generation.current) setError(e.message); }); }, 750);
    return () => { current = false; clearTimeout(timer); };
  }, [operation, busy, call, accept]);
  async function run(action: () => Promise<any>, done?: (value: any) => void) {
    const epoch = ++generation.current; setBusy(true); setError('');
    try { const value = await action(); if (live.current && epoch === generation.current) done?.(value); }
    catch (e) { if (live.current && epoch === generation.current) setError(e instanceof Error ? e.message : String(e)); }
    finally { if (live.current && epoch === generation.current) setBusy(false); }
  }
  function chooseOperation(value?: RecordView) { generation.current++; setOperation(value); setFile(undefined); setHistory(undefined); setError(''); requestId.current = undefined; }
  const candidates = workspaces.filter(w => w.managed && w.state === 'active' && w.instanceKey && w.id !== workspace.id && w.layout !== 'gitlink');
  const terminal = operation && ['completed', 'cancelled'].includes(operation.state);
  async function apply() {
    let current = operation!;
    for (let i = 0; i < 32 && live.current; i++) {
      current = await call({ action: 'apply', operationId: current.operationId });
      if (live.current) accept(current);
      if (current.state !== 'applying' || current.error) break;
    }
    if (live.current) onApplied(); return current;
  }
  const textStyle = { color: c.foregroundMuted, fontSize: 11, lineHeight: 17 };
  return <Dialog id="workspace-integration" title={enabled ? '合并并关联（实验）' : '合并记录（实验已关闭）'} compact width={640} height={720} onClose={onClose}
    footer={<Row end><Button onPress={onClose}>关闭</Button></Row>}>
    <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }}>
      <Label strong>{workspace.displayName || workspace.id}</Label>
      <Label muted>{enabled ? '先在临时目录合并，核验后应用。仅关联来源会话，当前配置和上下文保持原样。' : '仍可查看来源、取消任务和清理干净的临时目录。'}</Label>
      {loading ? <Label muted>读取合并记录…</Label> : <Row><Button id="integration-new" disabled={busy || !enabled || workspace.state !== 'active'} onPress={() => chooseOperation()}>新建合并</Button><Button disabled={busy} onPress={() => { void run(() => call({ action: 'list', workspaceId: workspace.id }), value => setOperations(value.operations)); }}>刷新记录</Button></Row>}
      {!operation && enabled && !loading ? <>
        <Section title="选择来源 Workspace">
          {candidates.map(w => <Pressable key={w.instanceKey} accessibilityRole="checkbox" accessibilityLabel={'合并来源：' + (w.displayName || w.id)} accessibilityState={{ checked: selected.includes(w.instanceKey!), disabled: busy }} disabled={busy} onPress={() => { requestId.current = undefined; setSelected(old => old.includes(w.instanceKey!) ? old.filter(k => k !== w.instanceKey) : old.length < 8 ? [...old, w.instanceKey!] : old); }} style={{ flexDirection: 'row', gap: 10, paddingVertical: 10, minHeight: 44, borderBottomWidth: 1, borderBottomColor: c.border }}><Text style={{ color: c.accent }}>{selected.includes(w.instanceKey!) ? '☑' : '□'}</Text><Label>{w.displayName || w.id}</Label></Pressable>)}
          {!candidates.length ? <Label muted>暂无其他可合并的平铺 Workspace。</Label> : null}
        </Section>
        <Toggle label="代码已手动合并，仅核验并关联来源" checked={registerOnly} onChange={value => { requestId.current = undefined; setRegisterOnly(value); }}/>
        <Button id="integration-start" variant="primary" disabled={busy || !selected.length || !workspace.instanceKey} onPress={() => {
          requestId.current ||= 'integration-' + Date.now() + '-' + Math.random().toString(36).slice(2);
          void run(() => call({ action: 'start', requestId: requestId.current, workspaceId: workspace.id, instanceKey: workspace.instanceKey, sources: candidates.filter(w => selected.includes(w.instanceKey!)).map(w => ({ id: w.id, instanceKey: w.instanceKey! })), registerOnly }), accept);
        }}>{busy ? '提交中…' : registerOnly ? '核验并关联' : '准备合并'}</Button>
      </> : null}
      {operation ? <>
        <Section title={states[operation.state] || operation.state}>
          <Text selectable style={textStyle}>操作号：{operation.operationId}</Text>
          {operation.repositories.map(repo => <View key={repo.id} style={{ gap: 5, paddingVertical: 7 }}>
            <Label strong>{repo.id} · {{ pending: '等待处理', merging: '正在合并', conflict: '冲突待处理', ready: '已准备', applying: '正在应用', applied: '已合入' }[repo.state]}</Label>
            {!repo.cleaned && !operation.registerOnly ? <Text selectable style={textStyle}>临时目录：{repo.stagePath}</Text> : null}
            {(repo.conflicts.length ? repo.conflicts : operation.error ? repo.editablePaths : []).map(path => <Button key={path} variant="link" disabled={busy} onPress={() => { void run(() => call({ action: 'read-file', operationId: operation.operationId, repositoryId: repo.id, path }), value => setFile({ repositoryId: repo.id, path, ...value })); }}>{path}</Button>)}
          </View>)}
          {operation.error ? <Label warning>{operation.error}</Label> : null}
          {operation.running ? <Label muted>正在处理，可关闭此窗口，之后从记录继续。</Label> : !terminal ? <Row>
            {operation.registerOnly || !operation.repositories.some(r => ['applying', 'applied'].includes(r.state)) ? <Button id="integration-continue" disabled={busy || !enabled} onPress={() => { setFile(undefined); void run(() => call({ action: 'continue', operationId: operation.operationId }), accept); }}>{operation.state === 'ready' ? '重新核对临时目录' : '继续核对'}</Button> : null}
            {!operation.registerOnly && operation.repositories.every(r => ['ready', 'applying', 'applied'].includes(r.state)) ? <Button id="integration-apply" variant="primary" disabled={busy || !enabled} onPress={() => { void run(apply, accept); }}>{busy ? '应用中…' : '已核验，应用到目标'}</Button> : null}
          </Row> : null}
          {!terminal ? <Button id="integration-cancel" disabled={busy} onPress={() => { void run(() => call({ action: 'cancel', operationId: operation.operationId }), accept); }}>取消后续操作，保留解决成果</Button> : !operation.repositories.every(r => r.cleaned) && !operation.registerOnly ? <Button id="integration-cleanup" disabled={busy} onPress={() => { void run(() => call({ action: 'cleanup', operationId: operation.operationId }), accept); }}>清理干净的临时目录</Button> : null}
        </Section>
        {file ? <Section title={'解决冲突：' + file.path}>
          <Field id="integration-conflict-content" label="解决后的内容" value={file.content} multiline minHeight={220} onChange={content => setFile(old => old ? { ...old, content } : old)}/>
          <Row><Button id="integration-save-file" disabled={busy || !enabled} onPress={() => { void run(() => call({ action: 'write-file', operationId: operation.operationId, ...file }), value => { setFile(undefined); accept(value.operation); }); }}>保存并暂存</Button><Button disabled={busy} onPress={() => setFile(undefined)}>收起</Button></Row>
        </Section> : null}
        <Section title={operation.state === 'completed' ? '已关联的来源会话' : '本次来源会话'}>
          {operation.sources.map(source => <View key={source.instanceKey} style={{ gap: 7 }}>
            <Label strong>{source.displayName}</Label>
            {!source.sessions.length ? <Label muted>此 Workspace 尚无已记录的来源会话。</Label> : source.sessions.map(session => <View key={session.agentId} style={{ gap: 5 }}><Label>{session.name}</Label><Row><Button disabled={busy} onPress={() => { void run(() => call({ action: 'history', operationId: operation.operationId, sourceAgentId: session.agentId }), value => setHistory({ agentId: session.agentId, ...value })); }}>查看历史</Button>{onOpenSession ? <Button onPress={() => onOpenSession(session.agentId)}>打开原会话</Button> : null}</Row></View>)}
          </View>)}
          {history ? <View style={{ gap: 9 }}>{history.items.map((item, i) => item.text ? <View key={i} style={{ gap: 3 }}><Label muted>{item.type === 'user_message' ? '用户' : '助手'}</Label><Text selectable style={{ color: c.foreground, fontSize: 12, lineHeight: 19 }}>{item.text}</Text></View> : null)}{history.hasMore ? <Button disabled={busy} onPress={() => { void run(() => call({ action: 'history', operationId: operation.operationId, sourceAgentId: history.agentId, cursor: history.nextCursor }), value => setHistory(old => old ? { ...value, agentId: old.agentId, items: [...old.items, ...value.items] } : old)); }}>更早的消息</Button> : <Label muted>已到历史起点。</Label>}</View> : null}
        </Section>
      </> : null}
      {operations.length ? <Section title="合并记录" collapsible initiallyOpen={false}>{operations.map(r => <Button key={r.operationId} disabled={busy} variant="link" onPress={() => chooseOperation(r)}>{r.sources.map(s => s.displayName).join('、')} · {states[r.state]} · {r.createdAt.slice(0, 16).replace('T', ' ')}</Button>)}</Section> : null}
      {error ? <Label warning>{error}</Label> : null}
    </ScrollView>
  </Dialog>;
}
