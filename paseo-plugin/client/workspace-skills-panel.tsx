import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { localSkillsRpc, type LocalSkill } from '../shared/local-skills';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useRpc } from '@getpaseo/plugin/client';
import { Button, Card, Field, Label, Row, Section, Toggle, useColors } from './extensions/project-communications/ui';
import { workspaceSkillsRpc, type ProjectSkillStatus, type SkillAccessDraft, type SkillConfiguration } from '../shared/workspace-skills';

const draftStatus: Record<SkillAccessDraft['state'], string> = {
  pending: '待确认', approved: '已允许本次申请', denied: '已拒绝',
  sending: '正在确认提交结果', unknown: '提交结果待确认', received: '已收到提交结果',
};

type Props = { projectConfig: string; foreground: boolean; connectionRevision?: number };

export function WorkspaceSkillsPanel({ projectConfig, foreground, connectionRevision }: Props) {
  const call = useRpc(workspaceSkillsRpc);
  const localCall = useRpc(localSkillsRpc);
  const cache = useQueryClient();
  const localKey = ['project-local-skills',projectConfig];
  const local = useQuery({
    queryKey:localKey,enabled:foreground,
    queryFn:()=>localCall({projectConfig,action:'project.list'}),
  });
  const changeLocal = useMutation({
    mutationFn:({skill,action}:{skill:LocalSkill;action:'project.install'|'project.disable'})=>
      localCall({projectConfig,packageId:skill.id,revision:skill.revision,action}),
    onSuccess:result=>cache.setQueryData(localKey,result),
    onError:()=>{void local.refetch();},
  });
  const localBusy=local.isFetching || changeLocal.isPending;
  const localError=String(local.error || changeLocal.error || '');
  const [project, setProject] = useState<ProjectSkillStatus>();
  const area=local.data?.[0]?.area || project?.area;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editing,setEditing] = useState<SkillConfiguration>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!foreground) return;
    setEditing(undefined);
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

  async function change(action: 'project.save' | 'project.disable', configuration = project?.configuration) {
    if (!project || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await call({ projectConfig, action, projectRevision: project.revision, configuration });
      setEditing(undefined);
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

  const active = project?.configuration;
  const source = active ? project?.sources.find(item=>item.id===active.sourceId && item.sourceAccountId===active.sourceAccountId)
    : project?.sources.length===1 ? project.sources[0] : undefined;
  const canEnable = project?.connectionState === 'available' && Boolean(source);
  const canRenew = active && source && project?.error === 'project_connection_changed' && project.connectionRevision;
  const c=useColors();
  const skillRow={borderBottomWidth:1,borderColor:c.border,paddingVertical:13,gap:7};
  const diagnostic = project?.error==='route_missing' ? '钉钉文档服务暂不可用'
    : project?.error==='project_connection_changed' ? '服务连接已变更，请重新核验。'
    : project?.error==='skill_source_account_changed' ? '来源账号已变更，请在 Communications 核对绑定。' : project?.error;
  return <View testID="workspace-skills-panel" style={{ gap: 0 }}>
    <Row>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Label strong>内置技能</Label>
        {area ? <Label muted>{area}</Label> : null}
      </View>
      {busy ? <ActivityIndicator size="small" /> : null}
      <Button variant="ghost" icon="RefreshCw" label="刷新技能" disabled={busy || localBusy} onPress={() => {void local.refetch();setRefresh(value => value + 1);}} />
    </Row>
    <View style={{marginTop:10,borderTopWidth:1,borderColor:c.border}}/>
    {project ? <View testID="project-skill-dingtalk-resources" style={skillRow}>
      <Row>
        <View style={{flex:1,minWidth:100,gap:3}}>
          <Label strong>钉钉文档与文件</Label>
          <Label muted>{project.enabled ? '已启用' : '未启用'}</Label>
        </View>
        {project.enabled && active && canEnable && !editing ?
          <Button disabled={busy} onPress={()=>setEditing({...active})}>区域设置</Button> : null}
        {project.enabled ? <Button disabled={busy} onPress={() => void change('project.disable')}>停用</Button>
          : canEnable ? <Button variant="primary" disabled={busy} onPress={() => void change('project.save')}>安装</Button> : null}
      </Row>
      {diagnostic?<Label warning>{diagnostic}</Label>:null}
      {source ? <Label muted>{source.name} · {source.sourceAccountId} · {active?.allowWrites ? '允许直接写入' : '只读'}</Label> : null}
      {active?.defaultFolderUrl ? <Label muted>默认目录 {active.defaultFolderUrl}</Label> : null}
      {editing && active && project.enabled ? <>
        <Field label="默认文件夹链接" value={editing.defaultFolderUrl||''} placeholder="可选，留空时指定目标链接"
          onChange={url=>setEditing({...editing,defaultFolderUrl:url.trim()||undefined})}/>
        <Toggle label="允许此区域直接写入" disabled={busy || (!editing.allowWrites && !project.writeAvailable)}
          checked={Boolean(editing.allowWrites)} onChange={value=>setEditing({...editing,allowWrites:value})}/>
        <Label muted>仅适用于执行模式。更改后已有会话需重新打开。</Label>
        <Row>
          <Button disabled={busy} onPress={()=>setEditing(undefined)}>取消</Button>
          <Button variant="primary" disabled={busy} onPress={()=>void change('project.save',editing)}>保存区域设置</Button>
        </Row>
      </> : null}
      {canRenew ? <Button disabled={busy} onPress={()=>void change('project.save',
        {...active!,connectionRevision:project.connectionRevision!,allowWrites:false})}>重新核验并只读启用</Button> : null}
      {!canEnable && !diagnostic ? <Label muted>{!active && project.sources.length>1
        ? '有多个已登录来源，请在 Communications 核对来源绑定。' : '请在 Communications 确认服务与授权。'}</Label> : null}
      {project.enabled && project.workspaces.some(item => item.state === 'reopen_required') ? <Label muted>已有会话重新打开后生效。</Label> : null}
    </View> : null}
    {local.data?.map(skill => <View key={skill.id} testID={'project-skill-'+skill.id} style={skillRow}>
        <Row>
          <View style={{flex:1,minWidth:100,gap:3}}>
            <Label strong>{skill.name}</Label>
            <Label muted>{skill.installed ? (skill.modified?'文件已变更':'已启用') : '未启用'}</Label>
          </View>
          {skill.installed && skill.installedVersion!==skill.version ?
            <Button disabled={localBusy} onPress={()=>changeLocal.mutate({skill,action:'project.install'})}>更新</Button> : null}
          {skill.installed ?
            <Button disabled={localBusy} onPress={()=>changeLocal.mutate({skill,action:'project.disable'})}>停用</Button> :
            <Button variant="primary" disabled={localBusy} onPress={()=>changeLocal.mutate({skill,action:'project.install'})}>安装</Button>}
        </Row>
        {skill.description ? <Label muted>{skill.description}</Label> : null}
        {skill.installed ? <Label muted>已有会话重新打开后生效。</Label> : null}
        {skill.modified ? <Label warning>已保留修改过的文件，请检查主工作区的技能目录。</Label> : null}
        {skill.legacyCopies ? <Label warning>检测到 {skill.legacyCopies} 份旧版副本。安装时仅清理可确认归属且未修改的文件。</Label> : null}
    </View>)}
    {localError ? <Label warning>{localError.includes('skill_user_file_conflict') ? '技能目录已有同名文件，未覆盖。'
      : localError.includes('skill_project_revision_conflict') ? '项目安装状态已变化，请核对刷新后的状态。' : localError}</Label> : null}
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
    {error ? <Label warning>{error}</Label> : null}
  </View>;
}
