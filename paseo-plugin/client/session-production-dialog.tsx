import {isIntegrationCarrier,readWorkspaceUsage,purposeLabels} from '../shared/workspace-usage';
import {useState} from 'react';
import {View,Text} from 'react-native';
import {ScrollView} from './native-components';
import {Button,Dialog,Label,Row,useColors} from './extensions/project-communications/ui';
import {productionLabels,type WorkspaceAnalysis} from '../shared/organizer';

export function SessionProductionDialog({workspaces,summary,onVerify,onClose}:{workspaces:WorkspaceAnalysis[];summary?:boolean;onVerify?():Promise<void>;onClose():void}){
 const c=useColors(),[checking,setChecking]=useState(false),[failed,setFailed]=useState(false);
 const check=async()=>{
   if(!onVerify||checking)return;
   setChecking(true);setFailed(false);
   try{await onVerify();}catch{setFailed(true);}finally{setChecking(false);}
 };
 const reason=(value:string)=>value==='git output exceeded limit'?'改动较大，Git 结果超出读取上限':value;
 return <Dialog id="session-production-evidence" title={summary?'工作区摘要':'Git 上线依据'} compact width={460} height={600} onClose={onClose} footer={<Row end>{onVerify?<Button icon="RefreshCw" disabled={checking} onPress={()=>void check()}>{checking?'核对中…':'核对上线'}</Button>:null}<Button onPress={onClose}>关闭</Button></Row>}>
  <ScrollView contentContainerStyle={{padding:16,gap:14}}>{workspaces.map(w=><View key={w.key} style={{gap:9}}>
   {failed?<Label warning>核对失败，保留上次结果</Label>:null}
   <Label strong>{w.manual?w.title:w.digest?.title||w.material.name}</Label>
   {summary?<View style={{gap:7}}>
     {w.digest||w.manual?<Label muted>{w.material.name}</Label>:null}
     <Label>{(w.manual?w.brief:w.digest?.brief)||w.material.taskBrief||'暂无摘要'}</Label>
     <Label muted>{w.retired?.historyOnly?'仅存历史':'已回收'} · {w.material.evidence.filter(e=>e.kind==='commit').length} 个已记录提交</Label>
   </View>:null}
   {isIntegrationCarrier(readWorkspaceUsage(w.material.usage))?<View style={{gap:5}}><Label muted>{purposeLabels[w.material.usage!.purpose]} · 按需求来源核对上线</Label>{w.material.usage!.requirements.map(ref=><Label key={ref.instanceKey}>{ref.displayName}</Label>)}{w.material.contribution?.unattributed.length?<Label warning>{w.material.contribution.unattributed.length} 个独立提交待归属</Label>:null}{w.material.contribution?.issues.map((message,i)=><Label key={i} warning>{message}</Label>)}</View>:w.material.repositories.map(repo=>{const state=repo.referenceUnavailable?'unknown':repo.committedState||repo.state;return <View key={repo.repositoryId} style={{gap:5,paddingVertical:8,borderBottomWidth:1,borderBottomColor:c.border}}>
    <Row><Label strong>{repo.repositoryId}</Label><Text style={{fontSize:12,color:state==='deployed'?c.statusSuccess:state==='unknown'?c.statusWarning:c.foregroundMuted}}>{w.retired?.snapshotOnly&&w.material.priorDeployment?.revisions[repo.repositoryId]?'上次已上线':productionLabels[state]}</Text></Row>
    {w.retired?.snapshotOnly?<>
      {repo.head?<Label muted>历史提交 {repo.head.slice(0,10)}</Label>:null}
      {w.material.priorDeployment?.revisions[repo.repositoryId]?
        <Label muted>{repo.productionRef} · {w.material.priorDeployment.revisions[repo.repositoryId].slice(0,10)} · {new Date(w.material.priorDeployment.at).toLocaleString()}</Label>:null}
      <Label muted>当前无法核对生产分支</Label>
    </>:<>
    <Label muted lines={2}>{repo.productionRef||'未配置生产分支'}{w.retired?' · 本地引用':''}</Label>
    {w.retired&&repo.head?<Label muted>保留提交 {repo.head.slice(0,10)}{repo.productionSha?' · 生产 '+repo.productionSha.slice(0,10):''}</Label>:null}
    {repo.publication&&repo.publication.basis!=='rollback'?<Label muted>{repo.publication.basis==='identical-tree'?'生产与工作区提交的内容一致':repo.publication.basis==='source-integrated'?'源码已合入 · 构建产物已替换':repo.publication.basis==='integrated'?'提交已合入生产分支':'等价改动已核对'}{repo.dirty?' · 有未提交改动':''}</Label>:<Label muted>已覆盖 {repo.covered} · 未覆盖 {Math.max(0,repo.pending-(repo.dirty?1:0))} · 待核实 {repo.uncertain}{repo.dirty?' · 有未提交改动':''}</Label>}
    {repo.reason&&(!repo.publication||repo.publication.basis==='rollback')?<Label warning>{reason(repo.reason)}</Label>:null}
    {repo.refreshError?<Label warning>{repo.refreshError}</Label>:null}
    <Label muted>{w.retired&&!w.retired.checkedAt?'上次记录 · ':''}{new Date(w.retired?.checkedAt||repo.observedAt).toLocaleString()}</Label>
    </>}
   </View>;})}
  </View>)}</ScrollView>
 </Dialog>;
}
