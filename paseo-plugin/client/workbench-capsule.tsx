import { QuotaCard } from './resources/quota-card';
import type { QuotaReader } from './resources/quota-reader';
import { usageColors } from './resources/quota-ring';
import { Icon, ScrollView } from './native-components';
import {UsageOverview} from './resources/usage-overview';
import { TestOverview } from './test-overview';
import { TEST_OBSERVATION_PROTOCOL } from '../shared/test-observation';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View, useWindowDimensions } from 'react-native';
import { useRpc, useWorkspace, type PluginButtonContentProps, type PluginClientContext } from '@getpaseo/plugin/client';
import { projectsQuery } from '../shared/projects';
import { observerQuery } from '../shared/observer';
import { observerSettings, observerSettingsRpc } from '../shared/settings';
import { createCapsuleRegistration } from './capsule-registration';
import { visibleConversation } from './composer-context';
import { localeFromHostProps } from './i18n';
import { useWorkbenchWorkspaceSnapshot } from './surface-context';
import { defaultOverviewFields, overviewProject, overviewRows, overviewSelection, overviewUsage, saveOverviewFields,
  type Overview, type OverviewField } from './workbench-overview';

type OpenWorkbench = (workspaceId: string, agentId?: string) => void;
export function createWorkbenchCapsule(client: PluginClientContext, open: OpenWorkbench, reader: QuotaReader) {
  return createCapsuleRegistration(client, target => function Content(props) {
    // A client can have several installations. Never read another host's
    // project/settings when opaque workspace IDs happen to overlap.
    if (props.host.id !== target.serverId || props.workspaceId !== target.workspaceId
      || props.context !== 'agent' || props.agentId !== target.agentId) return null;
    return <WorkspaceOverview {...props} key={JSON.stringify(target)} reader={reader} openWorkbench={open} />;
  });
}
export function observeWorkbenchCapsule(client: PluginClientContext, open: OpenWorkbench, reader: QuotaReader) {
  if (typeof client.addComposerPill !== 'function') return () => {};
  const capsule = createWorkbenchCapsule(client, open, reader);
  const update = () => {
    try { capsule.select(visibleConversation.get()); }
    catch {
      // Optional presentation must not break the shared native file observer.
      unsubscribe();
      try { capsule.close(); } catch { /* Host is already removing contributions. */ }
      console.info('[workbench] Composer capsule is unavailable on this client');
    }
  };
  const unsubscribe = visibleConversation.subscribe(update);
  update();
  return () => { unsubscribe(); capsule.close(); };
}

const strings = {
  zh: { title: '工作区概览', close: '关闭工作区概览', refresh: '刷新概览', fields: '显示字段', open: '打开 Workbench →',
    loading: '读取工作区…', error: '暂时无法读取工作区，请重试。', noProject: '当前会话尚未关联 Workbench 项目。',
    noWorkspace: '尚未选择工作区。请打开 Workbench 选择。', repositories: '仓库', purpose: '用途', branch: '分支',
    unknown: '未记录', saveError: '显示设置未保存，请重试。', development: '需求开发', 'test-integration': '测试集成', diagnostic: '排查验证' },
  en: { title: 'Workspace overview', close: 'Close workspace overview', refresh: 'Refresh overview', fields: 'Display fields', open: 'Open Workbench →',
    loading: 'Loading workspace…', error: 'Workspace unavailable. Please retry.', noProject: 'This conversation has no Workbench project.',
    noWorkspace: 'No workspace selected. Open Workbench to choose one.', repositories: 'Repositories', purpose: 'Purpose', branch: 'Branch',
    unknown: 'Not recorded', saveError: 'Display settings were not saved. Please retry.', development: 'Development', 'test-integration': 'Test integration', diagnostic: 'Diagnostics' },
};

export function WorkspaceOverview(props: PluginButtonContentProps & { openWorkbench: OpenWorkbench; reader: QuotaReader }) {
  const text = strings[localeFromHostProps(props) === 'zh-CN' ? 'zh' : 'en'];
  const colors = props.theme.colors;
  const {width} = useWindowDimensions();
  const zh = text === strings.zh;
  const agent = props.context === 'agent' ? props.agentId : undefined;
  const go = (target?: string) => {
    props.close();
    props.openWorkbench(props.workspaceId, props.layout.platform === 'web' ? target : agent);
  };
  const directoryFromHost = useWorkspace(props.workspaceId, workspace => workspace.directory);
  const snapshot = useWorkbenchWorkspaceSnapshot(props.workspaceId);
  const directory = directoryFromHost || snapshot?.directory || '';
  const projects = useRpc(projectsQuery), query = useRpc(observerQuery);
  const readSettings = useRpc(observerSettingsRpc.read), writeSettings = useRpc(observerSettingsRpc.write);
  const [state, setState] = useState<{ status: 'loading' | 'error' | 'ready'; overview?: Overview }>({ status: 'loading' });
  const [generation, refresh] = useState(0), [editing, setEditing] = useState(false);
  const [fields, setFields] = useState<OverviewField[]>(defaultOverviewFields), [saveError, setSaveError] = useState(false);
  const writeQueue = useRef(Promise.resolve()), mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let active = true;
    setState({ status: 'loading' });
    if (!directory) { setState({status:'error'}); return () => { active = false; }; }
    // Only runs while this popover is mounted, or after explicit Refresh.
    // No timers, per-session subscriptions, refresh/fetch Git mutations.
    void (async () => {
      const settings = readSettings({}).then(value => {
        if (value.status !== 'ready') return;
        const values = observerSettings.schema.parse(value.values);
        if (active) setFields(values.overviewFields ?? defaultOverviewFields);
        return values;
      }).catch(() => undefined);
      const registered = await projects({ directory });
      if (!active) return;
      const project = overviewProject(registered, directory);
      if (!project) { setState({ status: 'ready' }); return; }
      const listing = await query({ projectConfig: project.configPath, method: 'workspace.list', params: { includeTestCapability: true } });
      const values = await settings;
      if (!active) return;
      const selectedFields = values?.overviewFields ?? defaultOverviewFields;
      const rows = overviewRows(listing);
      const tests = (listing.result as { testObservationProtocol?: number }).testObservationProtocol === TEST_OBSERVATION_PROTOCOL;
      if (!active) return;
      let workspace = values && overviewSelection(values, props.host.id, props.workspaceId, project, rows);
      if (!workspace) {
        const identified = await query({ projectConfig: project.configPath, method: 'workspace.identify', params: { directory } });
        if (!active) return;
        if (!identified.ok) throw Error('identify_unavailable');
        const match = identified.result as { matched?: boolean; workspaceId?: string } | undefined;
        if (match?.matched === true) workspace = rows.find(row => row.id === match.workspaceId);
      }
      if (active) setState({ status: 'ready', overview: { project, workspace, fields: selectedFields, tests } });
    })().catch(() => { if (active) setState({ status: 'error' }); });
    return () => { active = false; };
  }, [directory, props.host.id, props.workspaceId, generation, projects, query, readSettings]);
  function toggle(field: OverviewField) {
    const next = fields.includes(field) ? fields.filter(item => item !== field) : [...fields, field];
    setFields(next); setSaveError(false);
    writeQueue.current = writeQueue.current.catch(() => {}).then(() => saveOverviewFields({ read: () => readSettings({}), write: writeSettings }, next))
      .catch(() => { if (mounted.current) setSaveError(true); });
  }
  const workspace = state.overview?.workspace, usage = workspace && overviewUsage(workspace);
  const label = { color: colors.foregroundMuted, fontSize: 12 };
  const button = { minWidth: 42, minHeight: 44, alignItems: 'center' as const, justifyContent: 'center' as const, paddingHorizontal: 5 };
  return <View testID="workbench-overview" style={{flex:1,minHeight:0,width:props.layout.compact?'100%':Math.min(324,width-28),maxWidth:'100%',paddingHorizontal:12}}>
    <View style={{flexDirection:'row',alignItems:'center',paddingVertical:3}}>
      <Pressable accessibilityRole="button" accessibilityLabel={text.open} onPress={()=>go()}
        style={{...button,flex:1,minWidth:0,flexDirection:'row',justifyContent:'flex-start',gap:7,paddingHorizontal:0}}>
        <Icon name="Layers" color={usageColors(props.theme).remaining} size={21}/>
        <Text numberOfLines={1} adjustsFontSizeToFit style={{color:colors.foreground,fontWeight:'600',fontSize:16,flexShrink:1}}>Workbench</Text>
        <Icon name="ChevronRight" color={colors.foregroundMuted} size={16}/>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={text.refresh} onPress={() => refresh(value => value + 1)} style={button}>
        <Icon name="RefreshCw" color={colors.foregroundMuted} size={17}/>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={text.fields} accessibilityState={{expanded:editing}} aria-expanded={editing} onPress={() => setEditing(value => !value)} style={button}>
        <Icon name="SlidersHorizontal" color={editing?usageColors(props.theme).remaining:colors.foregroundMuted} size={18}/>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={text.close} onPress={props.close} style={button}>
        <Icon name="X" color={colors.foreground} size={19}/>
      </Pressable>
    </View>
    <ScrollView testID="ww-overview-scroll" style={{flex:1,minHeight:0}} contentContainerStyle={{gap:16,paddingBottom:8}}>
    {editing ? <View testID="workbench-overview-fields" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {(['repositories', 'purpose', 'branch'] as const).map(field => <Pressable key={field} accessibilityRole="checkbox" accessibilityLabel={text[field]}
        accessibilityState={{ checked: fields.includes(field) }} aria-checked={fields.includes(field)} onPress={() => toggle(field)} style={{...button,flexDirection:'row',gap:5}}>
        <Icon name={fields.includes(field)?'SquareCheck':'Square'} color={colors.foregroundMuted}/><Text style={label}>{text[field]}</Text>
      </Pressable>)}
    </View> : null}
    {saveError ? <Text style={{ ...label, color: colors.statusWarning }}>{text.saveError}</Text> : null}
    <QuotaCard refresh={generation} reader={props.reader} host={props.host} theme={props.theme} layout={props.layout} workspaceId={props.workspaceId} agentId={agent} zh={zh}/>
    {state.status === 'loading' ? <View style={{ flexDirection: 'row', gap: 8 }}><ActivityIndicator size="small" color={colors.foregroundMuted} /><Text style={label}>{text.loading}</Text></View>
      : state.status === 'error' ? <Text style={label}>{text.error}</Text>
      : !state.overview ? <Text style={label}>{text.noProject}</Text>
      : !workspace ? <Text style={label}>{text.noWorkspace}</Text>
      : <View testID="workbench-overview-facts" style={{ gap: 8 }}>
        <View testID="ww-workspace-title" style={{flexDirection:'row',alignItems:'center',gap:7}}>
          <Icon name="Folder" size={17} color={colors.foregroundMuted}/>
          <Text numberOfLines={1} style={{flex:1,color:colors.foreground,fontSize:14,fontWeight:'600'}}>{workspace.displayName || workspace.id}</Text>
          {fields.includes('repositories') && <View accessible accessibilityLabel={text.repositories+' '+workspace.repositoryCount} style={{flexDirection:'row',gap:4,alignItems:'center'}}>
            <Icon name="FolderTree" size={14} color={colors.foregroundMuted}/>
            <Text style={label}>{workspace.repositoryCount}</Text>
          </View>}
        </View>
        {(fields.includes('purpose') && usage || fields.includes('branch')) && <View style={{flexDirection:'row',alignItems:'center',gap:8,paddingLeft:24}}>
          {fields.includes('purpose') && usage && <Text style={label}>{text[usage.purpose]}</Text>}
          {fields.includes('branch') && <View accessible accessibilityLabel={text.branch+' '+(workspace.currentRef||text.unknown)} style={{flexDirection:'row',alignItems:'center',gap:4,flexShrink:1}}>
            <Icon name="GitBranch" size={13} color={colors.foregroundMuted}/>
            <Text numberOfLines={1} style={{...label,flexShrink:1}}>{workspace.currentRef||'—'}</Text>
          </View>}
        </View>}
        {state.overview.tests && workspace.state === 'active' && workspace.instanceKey && <TestOverview key={JSON.stringify([state.overview.project.configPath, workspace.instanceKey, generation])}
          project={state.overview.project.configPath} workspace={workspace.id} instance={workspace.instanceKey} props={props} zh={text === strings.zh}
          open={() => go()}/>}
        <UsageOverview key={JSON.stringify([props.host.id,props.workspaceId,workspace.id,generation])} project={state.overview.project.configPath} workspace={workspace.id} props={props} zh={text===strings.zh} open={go}/>
      </View>}
      {!workspace && agent && props.layout.platform==='web' && <Pressable accessibilityRole="button" onPress={()=>go(agent)} style={{...button,flexDirection:'row',gap:6}}>
        <Icon name="MessageSquare" color={colors.foregroundMuted}/><Text style={label}>{zh?'会话视图':'Session view'}</Text>
      </Pressable>}
    </ScrollView>
  </View>;
}
