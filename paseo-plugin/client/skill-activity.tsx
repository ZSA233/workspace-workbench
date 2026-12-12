import { useState } from 'react';
import { View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRpc } from '@getpaseo/plugin/client';
import { communicationsSkillsRpc } from '../shared/communications-skills';
import type { SkillProgress, SkillDraft, ReviewInput } from '../shared/skill-management';
import { Button, Card, Dialog, Field, Label, Row, Section } from './extensions/project-communications/ui';
import { ScrollView } from './native-components';

type Scope = {projectConfig:string; connectionRevision:number};

function status(row: SkillProgress) {
  if (row.restricted) return '授权已变化，结果受限';
  if (row.itemState === 'delivered') return '已发布';
  if (row.itemState === 'rejected') return '已放弃';
  if (row.actionPending) return '操作待核实，请查原回执';
  if (row.itemState === 'publishing') return '正在发布';
  if (row.itemState === 'failed') return '发布失败';
  if (row.state === 'uncertain' || row.itemState === 'uncertain') return '结果未知，请查原回执';
  if (row.awaitingReview) return '草稿待审核';
  if (row.state === 'dispatching') return '正在提交';
  if (row.completed && row.submissionState === 'not_submitted') return '未提交';
  if (row.completed) return '已完成';
  return '待核实';
}

export function SkillActivity({projectConfig,connectionRevision,foreground}: Scope & {foreground:boolean}) {
  const rpc = useRpc(communicationsSkillsRpc);
  const scope = {projectConfig,connectionRevision};
  const [selected,setSelected] = useState<SkillProgress>();
  const key = ['communications-skills',projectConfig,connectionRevision,'activity'];
  const query = useQuery({queryKey:key,enabled:foreground,queryFn:()=>rpc({...scope,action:'activity'}),
    refetchInterval:foreground ? 15000 : false, refetchOnWindowFocus:false});
  const rows = query.data?.activity || [];
  if (query.isError) return <Row><Label warning>读取操作记录失败</Label><Button onPress={()=>void query.refetch()}>重试</Button></Row>;
  if (!rows.length && !selected) return null;
  return <View style={{gap:8}}>
    <Section title="写入与草稿" collapsible initiallyOpen={rows.some(row=>!row.completed)}>
      {rows.map(row=><Card key={JSON.stringify([row.id,row.requestId])}>
        <Row>
          <View style={{flex:1,minWidth:0}}>
            <Label strong>{row.id} · {row.toolId}</Label>
            <Label muted>{status(row)} · {new Date(row.updatedAt).toLocaleString()}</Label>
          </View>
          <Button onPress={()=>setSelected(row)}>{row.awaitingReview && !row.restricted ? '查看草稿' : '查原回执'}</Button>
        </Row>
      </Card>)}
    </Section>
    {selected ? <ReviewDialog scope={scope} row={selected} queryKey={key} close={()=>{setSelected(undefined);void query.refetch();}}/> : null}
  </View>;
}

function ReviewDialog({scope,row,queryKey,close}: {scope:Scope;row:SkillProgress;queryKey:(string|number)[];close:()=>void}) {
  const rpc = useRpc(communicationsSkillsRpc);
  const cache = useQueryClient();
  const target = {...scope,id:row.id,requestId:row.requestId};
  const key = [...queryKey,'receipt',row.id,row.requestId];
  const current = useQuery({queryKey:key,queryFn:()=>rpc({...target,action:'receipt'}),retry:false,
    gcTime:0,refetchOnWindowFocus:false,refetchOnReconnect:false});
  const review = useMutation({
    mutationFn:(review:ReviewInput)=>rpc({...target,action:'review',review}),retry:false,
    onSuccess:data=>cache.setQueryData(key,data),
    onSettled:()=>cache.invalidateQueries({queryKey,exact:true}),
  });
  const progress = current.data?.progress, draft = current.data?.draft;
  const busy = current.isFetching || review.isPending;
  const error = current.isError || review.isError;
  const editable = !error && !busy && progress?.awaitingReview && !progress.restricted &&
    !progress.completed && !progress.actionPending && draft && ['received','held','ready'].includes(draft.state);
  return <Dialog title="操作详情" onClose={() => {if (!busy) close();}} id="skill-review-dialog"
    footer={<>
      <Button disabled={busy} onPress={()=>{review.reset();void current.refetch();}}>查原回执</Button>
      <Button disabled={busy} onPress={close}>完成</Button>
    </>}>
    <ScrollView contentContainerStyle={{padding:16,gap:10}}>
      <Label strong>{row.id} · {row.version} · {row.toolId}</Label>
      <Label muted>请求 {row.requestId}</Label>
      {busy ? <Label muted>正在核对…</Label> : error ?
        <Label warning>无法确认操作结果，请查原回执。授权或草稿已变化时请重新核验。</Label> :
        progress ? <Label strong>{status(progress)}</Label> : null}
      {progress?.error ? <Label warning>{progress.error}</Label> : null}
      {!busy && !error && draft && !progress?.restricted ? <DraftBody key={draft.sha256 + draft.itemVersion} draft={draft}
        editable={Boolean(editable)} onReview={value=>review.mutate(value)} /> : null}
    </ScrollView>
  </Dialog>;
}

function DraftBody({draft,editable,onReview}:{draft:SkillDraft;editable:boolean;onReview:(value:ReviewInput)=>void}) {
  const {itemId,itemVersion,sha256}=draft;
  const [decision,setDecision]=useState<ReviewInput['decision']>();
  const [title,setTitle]=useState(draft.title || ''), [content,setContent]=useState(draft.content);
  const editing=decision==='edit';
  return <>
    <Label muted>{draft.operation} · 目标 {draft.bindingId} · 第 {itemVersion} 版</Label>
    {editing ? <>
      <Field label="标题" value={title} onChange={setTitle}/>
      <Field label="正文" multiline minHeight={200} value={content} onChange={setContent}/>
    </> : <>
      {draft.title ? <Label strong>{draft.title}</Label> : null}
      <Label>{draft.content}</Label>
    </>}
    {editable ? decision ? <>
      <Label warning>{editing ? '保存后需重新审核。' : decision==='publish' ? '确认将这一版写入目标文档？' : '确认放弃这一版草稿？'}</Label>
      <Row>
        <Button onPress={()=>{setDecision(undefined);setTitle(draft.title||'');setContent(draft.content);}}>取消</Button>
        <Button variant="primary" disabled={editing && (!content.trim() || (title===(draft.title||'') && content===draft.content))}
          onPress={()=>onReview({decision,itemId,itemVersion,sha256,...(editing ? {title,content} : {})})}>
          {editing ? '保存草稿' : decision==='publish' ? '确认发布' : '确认放弃'}
        </Button>
      </Row>
    </> : <Row>
      <Button onPress={()=>setDecision('edit')}>编辑</Button>
      <Button onPress={()=>setDecision('discard')}>放弃</Button>
      <Button variant="primary" onPress={()=>setDecision('publish')}>发布</Button>
    </Row> : null}
  </>;
}
