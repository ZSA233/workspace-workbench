import { useEffect, useState } from 'react';
import { useRpc } from '@getpaseo/plugin/client';
import type { PluginWorkspacePanelProps } from '@getpaseo/plugin/client';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { observerQuery } from '../shared/observer';
import { purposeLabels, readWorkspaceUsage, type WorkspacePurpose, type WorkflowSettings } from '../shared/workspace-usage';
import type { WorkspaceSummary } from './model';
import { ScrollView } from './native-components';
import { Button, CommunicationsTheme, Dialog, Field, Label, Row, Search, Section, Toggle, useColors, useTouch } from './extensions/project-communications/ui';

type Props = { projectConfig: string; mode: 'settings' | 'usage'; workspace?: WorkspaceSummary; workspaces: WorkspaceSummary[]; theme: PluginWorkspacePanelProps['theme']; onClose(): void; onSaved(): void | Promise<void> };
export function WorkspaceWorkflowDialog(props: Props) {
  return <CommunicationsTheme theme={props.theme}><Editor key={props.projectConfig+':'+props.mode+':'+props.workspace?.instanceKey} {...props}/></CommunicationsTheme>;
}
function Editor({ projectConfig, mode, workspace:initialWorkspace, workspaces, onClose, onSaved }: Props) {
  const [workspace,setWorkspace]=useState(initialWorkspace),[ready,setReady]=useState(false);
  const rpc = useRpc(observerQuery), c = useColors(), touch=useTouch(), usage = readWorkspaceUsage(workspace?.usage);
  const [settings, setSettings] = useState<WorkflowSettings>(), [enabled, setEnabled] = useState(true), [branches, setBranches] = useState<Record<string,string>>({});
  const [purpose, setPurpose] = useState<WorkspacePurpose | null>(usage?.purpose || null), [selected, setSelected] = useState(usage?.requirements.map(r=>r.instanceKey)||[]), [search, setSearch] = useState('');
  const [error, setError] = useState(''), [saving, setSaving] = useState(false);
  useEffect(() => {
    let current = true;
    void rpc({ projectConfig, method:mode==='settings'?'workflow.settings.get':'workspace.usage.get', params:mode==='settings'?{}:{workspaceId:initialWorkspace?.id,instanceKey:initialWorkspace?.instanceKey} }).then(result => {
      if (!current) return; if (!result.ok) throw Error(result.error?.message || '读取失败');
      if(mode==='settings'){const value = result.result as WorkflowSettings; setSettings(value); setEnabled(value.enabled); setBranches(value.testBranches);}
      else {const value=result.result as {usage?:unknown;usageRevision:string},saved=readWorkspaceUsage(value.usage);setWorkspace({...initialWorkspace!,usage:saved,usageRevision:value.usageRevision});setPurpose(saved?.purpose||null);setSelected(saved?.requirements.map(r=>r.instanceKey)||[]);}
      setReady(true);
    }).catch(e => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [projectConfig, mode]);
  const candidates = workspaces.filter(w=>w.managed && w.state==='active' && w.instanceKey && w.id!==workspace?.id && (!w.usage || w.usage.purpose==='development'));
  const changed = mode==='settings' ? !!settings&&(enabled!==settings.enabled||JSON.stringify(branches)!==JSON.stringify(settings.testBranches))
    : purpose!==(usage?.purpose||null)||JSON.stringify([...selected].sort())!==JSON.stringify((usage?.requirements.map(r=>r.instanceKey)||[]).sort());
  const missing = selected.filter(key=>!candidates.some(w=>w.instanceKey===key));
  async function save() {
    if(!ready||saving)return;
    setSaving(true); setError('');
    try {
      const params = mode==='settings' ? { revision:settings!.revision, enabled, testBranches:Object.fromEntries(Object.entries(branches).filter(([,ref])=>ref.trim()).map(([key,ref])=>[key,ref.trim()])) } : {
        workspaceId:workspace!.id, instanceKey:workspace!.instanceKey, revision:workspace!.usageRevision, purpose,
        requirementWorkspaceIds:purpose ? selected.map(key=>candidates.find(w=>w.instanceKey===key)?.id).filter(Boolean) : [],
        requirementInstanceKeys:Object.fromEntries(candidates.filter(w=>selected.includes(w.instanceKey!)).map(w=>[w.id,w.instanceKey])),
      };
      const result = await rpc({ projectConfig, method:mode==='settings'?'workflow.settings.save':'workspace.usage.save', params });
      if (!result.ok) throw Error(result.error?.message || '保存失败'); await onSaved(); onClose();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setSaving(false); }
  }
  const choose = (key:string) => setSelected(old=>old.includes(key)?old.filter(k=>k!==key):[...old,key]);
  return <Dialog id={mode==='settings'?'workflow-settings':'workspace-usage'} title={mode==='settings'?'开发流程设置':'工作区用途'} compact width={420} height={580} onClose={()=>{if(!saving)onClose();}}
    footer={<Row end><Button disabled={saving} onPress={onClose}>取消</Button><Button id="workflow-save" variant="primary" disabled={!ready||saving||!changed||mode==='usage'&&(!workspace?.usageRevision||missing.length>0)} onPress={()=>{void save();}}>{saving?'保存中…':'保存'}</Button></Row>}>
    <ScrollView contentContainerStyle={{padding:16,gap:14}}>
      {!ready&&!error?<ActivityIndicator color={c.accent}/>:ready&&mode==='settings'?<>
        <Toggle label="MCP 开发流程引导" checked={enabled} onChange={setEnabled}/>
        <Label muted>在原有工具调用中补充用途默认值与提醒。</Label>
        <Field id="workflow-test-ref" label="默认测试分支" value={branches['*']||'origin/test'} onChange={value=>setBranches(old=>({...old,'*':value}))}/>
        <Section title="按仓库覆盖测试分支" collapsible initiallyOpen={false}>{settings?.repositories?.map(repo=><Field key={repo.id} label={repo.name} value={branches[repo.id]||branches[repo.path]||''} placeholder={branches['*']||'origin/test'} onChange={value=>setBranches(old=>{const next={...old};delete next[repo.path];if(value.trim())next[repo.id]=value;else delete next[repo.id];return next;})}/>)}</Section>
        <Label muted>明确指定的基线优先；生产分支沿用 Git 中的配置。</Label>
      </>:ready?<>
        <Label strong lines={2}>{workspace?.displayName||workspace?.id}</Label>
        <View style={{gap:6}}>{[{id:null,label:'未指定（保留原判断）'},...Object.entries(purposeLabels).map(([id,label])=>({id:id as WorkspacePurpose,label}))].map(option=><Pressable key={option.id||'legacy'} accessibilityRole="radio" accessibilityLabel={option.label} aria-checked={purpose===option.id} accessibilityState={{checked:purpose===option.id}} onPress={()=>setPurpose(option.id)} style={{flexDirection:'row',alignItems:'center',gap:9,paddingVertical:8,minHeight:touch?44:32}}><Text style={{color:purpose===option.id?c.accent:c.foregroundMuted,fontSize:16}}>{purpose===option.id?'◉':'○'}</Text><Label>{option.label}</Label></Pressable>)}</View>
        {purpose?<Section title={purpose==='development'?'沿用的需求来源（可选）':'需求来源'} collapsible={purpose==='development'} initiallyOpen={purpose!=='development'||selected.length>0}>
          <Search value={search} onChange={setSearch} placeholder="搜索开发工作区"/>
          {candidates.filter(w=>!search||[w.displayName,w.id].some(s=>s?.toLocaleLowerCase().includes(search.toLocaleLowerCase()))).map(w=><Pressable key={w.instanceKey} accessibilityRole="checkbox" accessibilityLabel={'需求来源：'+(w.displayName||w.id)} aria-checked={selected.includes(w.instanceKey!)} accessibilityState={{checked:selected.includes(w.instanceKey!)}} onPress={()=>choose(w.instanceKey!)} style={{paddingVertical:9,minHeight:touch?44:32,flexDirection:'row',gap:9,borderBottomWidth:1,borderBottomColor:c.border}}><Text style={{color:selected.includes(w.instanceKey!)?c.accent:c.foregroundMuted}}>{selected.includes(w.instanceKey!)?'☑':'□'}</Text><Text style={{color:c.foreground,fontSize:12,flex:1}}>{w.displayName||w.id}</Text></Pressable>)}
          {missing.map(key=><Row key={key}><Label warning>原需求来源已不可用</Label><Button variant="link" onPress={()=>choose(key)}>移除</Button></Row>)}
          <Label muted>{purpose==='test-integration'?'测试集成单独展示；上线状态按所选需求核对。':'独立修复需回收到需求来源，或改为需求开发。'}</Label>
        </Section>:null}
        {workspace?.advisories?.filter(a=>a.code==='test_changes_in_development').map((a,i)=><View key={i} style={{gap:5}}><Label warning>{a.message}</Label><Text selectable style={{color:c.foregroundMuted,fontSize:11}}>{a.commits?.join('\n')}</Text></View>)}
      </>:null}
      {error?<Label warning>{error}</Label>:null}
    </ScrollView>
  </Dialog>;
}
