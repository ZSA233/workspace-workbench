import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useRpc } from '@getpaseo/plugin/client';
import { Button, Card, Label, Row, Section } from './extensions/project-communications/ui';
import { workspaceSkillsRpc, type ProjectSkillStatus, type SkillAccessDraft } from '../shared/workspace-skills';

const draftStatus: Record<SkillAccessDraft['state'], string> = {
  pending: '待确认', approved: '已允许本次申请', denied: '已拒绝',
  sending: '正在确认提交结果', unknown: '提交结果待确认', received: '已收到提交结果',
};

type Props = { projectConfig: string; foreground: boolean; connectionRevision?: number };

export function WorkspaceSkillsPanel({ projectConfig, foreground, connectionRevision }: Props) {
  const call = useRpc(workspaceSkillsRpc);
  const [project, setProject] = useState<ProjectSkillStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!foreground) return;
    let current = true;
    setBusy(true);
    setError('');
    void call({ projectConfig, action: 'project.status' }).then(result => {
      if (current) setProject(result.project);
    }).catch(error => {
      if (current) setError(String(error));
    }).finally(() => {
      if (current) setBusy(false);
    });
    return () => { current = false; };
  }, [projectConfig, foreground, connectionRevision, refresh]);

  async function change(action: 'project.save' | 'project.disable') {
    if (!project || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await call({ projectConfig, action, projectRevision: project.revision, configuration: project.configuration });
      setProject(result.project);
    } catch (error) {
      setError(String(error));
    } finally { setBusy(false); }
  }

  async function resolveDraft(draft: SkillAccessDraft, action: 'approve' | 'deny') {
    const owner = project?.workspaces.find(item => item.sessions.some(session => session.agentId === draft.agentId));
    if (!owner || busy) return;
    setBusy(true);
    setError('');
    try {
      const detail = await call({ projectConfig, action: 'status', ...owner.target });
      await call({ projectConfig, action, ...owner.target, revision: detail.status?.installation?.revision,
        projectRevision: project?.revision, draftId: draft.id, draftAgentId: draft.agentId });
      setRefresh(value => value + 1);
    } catch (error) {
      setError(String(error));
      setBusy(false);
    }
  }
  const sessions = new Map(project?.workspaces.flatMap(item => item.sessions.map(session => [session.agentId, session.title] as const)));
  const recentDrafts = project?.drafts.filter(draft => draft.state !== 'pending') || [];
  const pendingDrafts = project?.drafts.filter(draft => draft.state === 'pending') || [];

  const canEnable = project?.connectionState === 'available' && (project.configuration || project.sources.length === 1);
  return <View testID="workspace-skills-panel" style={{ gap: 12 }}>
    <Row>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Label strong>内置技能</Label>
        {project ? <Label muted>{project.area}</Label> : null}
      </View>
      {busy ? <ActivityIndicator size="small" /> : null}
      <Button icon="RefreshCw" label="刷新技能" disabled={busy} onPress={() => setRefresh(value => value + 1)} />
    </Row>
    {project ? <Card>
      <Label strong>钉钉文档与文件</Label>
      <Label muted>区域内的工作区和新会话共用</Label>
      <Row>
        <View style={{ flex: 1 }}><Label>{project.enabled ? '已启用' : '未启用'}</Label></View>
        {project.enabled ? <Button disabled={busy} onPress={() => void change('project.disable')}>停用</Button>
          : canEnable ? <Button variant="primary" disabled={busy} onPress={() => void change('project.save')}>安装</Button> : null}
      </Row>
      {!project.enabled && !canEnable ? <Label muted>请在 Communications 确认服务与授权。</Label> : null}
      {project.enabled && project.workspaces.some(item => item.state === 'reopen_required') ? <Label muted>已有会话重新打开后生效。</Label> : null}
    </Card> : null}
    {pendingDrafts.length ? <Section title="待确认的文档权限申请">
      {pendingDrafts.map(draft => <Card key={draft.scope + draft.id}>
        <Label strong>{draft.roleName ? draft.roleName + '（' + draft.role + '）' : draft.role}</Label>
        <Label muted>发起会话 {sessions.get(draft.agentId) || draft.agentId}</Label>
        <Label>{draft.url}</Label>
        <Label muted>{draft.reason}</Label>
        <Label muted>审批人 {draft.approverIds.map(id => draft.approverNames?.[id] || id).join('、')}</Label>
        <Row>
          <Button disabled={busy} variant="primary" onPress={() => void resolveDraft(draft, 'approve')}>允许本次申请</Button>
          <Button disabled={busy} onPress={() => void resolveDraft(draft, 'deny')}>拒绝</Button>
        </Row>
      </Card>)}
    </Section> : null}
    {recentDrafts.length ? <Section title="文档权限申请记录" collapsible initiallyOpen={false}>
      {recentDrafts.map(draft => <Card key={draft.scope + draft.id}>
        <Label strong>{draftStatus[draft.state]}</Label>
        <Label>{draft.url}</Label>
        <Label muted>发起会话 {sessions.get(draft.agentId) || draft.agentId}</Label>
        <Label muted>申请 ID {draft.requestId}</Label>
        {draft.state === 'unknown' || draft.state === 'sending' ? <Label warning>请到 Communications 核对提交结果。</Label> : null}
        {draft.receipt?.submissionState === 'submitted' ? <Label muted>已提交，等待审批。</Label> : null}
        {draft.receipt ? <Section title="服务回执" collapsible initiallyOpen={false}><Label>{JSON.stringify(draft.receipt, null, 2)}</Label></Section> : null}
      </Card>)}
    </Section> : null}
    {error || project?.error ? <Label warning>{error || project?.error}</Label> : null}
  </View>;
}
