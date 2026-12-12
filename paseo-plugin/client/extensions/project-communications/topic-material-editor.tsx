import {useMemo,useState} from 'react';
import {View} from 'react-native';
import {Icon,ScrollView,TextInput} from '../../native-components';
import type {TopicsClient} from '../../use-topics';
import { includedMessages, requirementMaterialText, requirementKey, type RequirementBasket } from '../../../shared/extensions/project-communications/requirements';
import { RequirementSelectedMaterial } from './requirement-content';
import type {IssueBasket} from '../../issue-selection';
import {basketContentEntries,type TopicBasket} from '../../topic-selection';
import type {ArchiveMessage} from '../../../shared/extensions/project-communications/topics';
import {messageText} from '../../../shared/extensions/project-communications/topics';
import {issueMaterialText,type SelectedIssue} from '../../../shared/extensions/project-communications/issues';
import {issueAssets} from '../../../shared/extensions/project-communications/issue-assets';
import {prepareTopicContent,topicBuiltInTemplates,topicContentOptions,topicTemplateError,TOPIC_TEXT_LIMIT,
  type TopicContentAlias,type TopicMaterialSettings,type TopicTemplate} from '../../../shared/extensions/project-communications/topic-content';
import {Badge,Button,Dialog,Field,Label,useColors} from './ui';
import {TopicAsset,TopicIcon} from './topic-ui';
import {flattenForwarded} from '../../../shared/extensions/project-communications/message-parts';
import {messageContent} from '../../../shared/extensions/project-communications/message-parts';
import {MessagePartContent} from './message-part-content';

export function useTopicMaterialDraft(basket:TopicBasket,issues:IssueBasket,settings:TopicMaterialSettings,note:string,aliases:TopicContentAlias[],requirements:RequirementBasket={},active=true){
  const timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone||'Asia/Shanghai';
  const options=useMemo(()=>({...topicContentOptions(settings,timeZone),aliases}),[settings,timeZone,aliases]);
  const draft=useMemo(()=>{
    if(!active)return {text:'',rows:[],people:[],conversation:false,unresolved:[],error:''};
    const analysis=Object.values(basket).filter(item=>item.includeAnalysis).map(item=>item.analysisText??(item.topic.lastAnswer||item.topic.summary||''));
    try{return {...prepareTopicContent([...basketContentEntries(basket),...Object.values(requirements).flatMap(includedMessages)],options,note,[...analysis,...Object.values(issues).map(issueMaterialText),...Object.values(requirements).map(requirementMaterialText)]),error:''};}
    catch(error){return {text:'',rows:[],people:[],conversation:false,unresolved:[],error:error instanceof Error?error.message:String(error)};}
  },[active,basket,issues,requirements,options,note]);
  return {draft,options};
}

type Props={client:TopicsClient;basket:TopicBasket;issues:IssueBasket;requirements?:RequirementBasket;settings:TopicMaterialSettings;note:string;locked:boolean;
  onSettings(settings:TopicMaterialSettings):void;onEdit(message:ArchiveMessage,text:string|undefined):void;
  onCopy?(kind:'issue'|'requirement',id:string,text:string|null|undefined):void;
  draft:ReturnType<typeof useTopicMaterialDraft>['draft']};
const shortName=(name:string,length=18)=>Array.from(name).length>length?Array.from(name).slice(0,length).join('')+'…':name;

export function TopicMaterialActions({basket,issues,requirements={},settings,note,locked,onSettings,draft,client}:Props){
  const [dialog,setDialog]=useState<'menu'|'people'|'preview'|''>(''),[editor,setEditor]=useState<TopicTemplate>();
  const templates=[...topicBuiltInTemplates,...settings.presets],preset=templates.find(item=>item.id===settings.presetId)||templates[0];
  const save=(value:TopicTemplate)=>{
    const previous=settings.presets.some(item=>item.id===value.id),id=previous?value.id:'custom-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8);
    onSettings({...settings,presetId:id,presets:previous?settings.presets.map(item=>item.id===id?value:item):[...settings.presets,{...value,id}]});setEditor(undefined);
  };
  return <>
    <View style={{flexDirection:'row',flexWrap:'wrap',alignItems:'center',gap:7}}>
      {draft.rows.length?<><View testID="topics-identity-choice" style={{flexDirection:'row',gap:3}}>
        <Button id="topics-identity-name" icon="UserRound" active={settings.identity==='name'} disabled={locked}
          onPress={()=>onSettings({...settings,identity:'name'})}>保留原名</Button>
        <Button id="topics-identity-alias" icon="CaseUpper" active={settings.identity==='alias'} disabled={locked}
          onPress={()=>onSettings({...settings,identity:'alias'})}>姓名缩写</Button>
      </View>
      <Badge tone="info">{draft.conversation?'对话 · 按时间':'简洁'}</Badge></>:null}
      {preset.id!=='forward'?<Badge>{shortName(preset.name,10)}</Badge>:null}
      {draft.unresolved.length?<Button variant="link" icon="CircleHelp" onPress={()=>setDialog('people')}>{draft.unresolved.length+' 待确认'}</Button>:null}
      <TopicIcon id="topics-material-menu" icon="Ellipsis" label="材料处理与预设" disabled={locked} onPress={()=>setDialog('menu')}/>
    </View>
    {dialog==='menu'?<Dialog title="材料处理" onClose={()=>setDialog('')} width={560} height={520}>
      <ScrollView contentContainerStyle={{padding:18,gap:16}}>
        <View style={{flexDirection:'row',flexWrap:'wrap',gap:7}}>
          {([['auto','自动','WandSparkles'],['conversation','对话','Users'],['text','文字','AlignLeft']] as const).map(([layout,label,icon])=>
            <Button key={layout} icon={icon} active={settings.layout===layout} onPress={()=>onSettings({...settings,layout})}>{label}</Button>)}
        </View>
        <View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8}}>
          <Button variant="link" icon="Users" onPress={()=>setDialog('people')}>查看对应</Button>
        </View>
        <View style={{gap:7}}><Label muted>说明预设</Label>
          {templates.map(item=><View key={item.id} style={{flexDirection:'row',alignItems:'center',gap:6}}>
            <View style={{flex:1}}><Button id={'topic-preset-'+item.id} icon={item.id===settings.presetId?'Check':'FileText'} active={item.id===settings.presetId}
              label={item.name} onPress={()=>onSettings({...settings,presetId:item.id})}>{shortName(item.name)}</Button></View>
            <TopicIcon icon="PenLine" label={'编辑预设 '+item.name} onPress={()=>setEditor(item)}/>
            {settings.presets.some(preset=>preset.id===item.id)?<TopicIcon icon="Trash2" label={'删除预设 '+item.name} onPress={()=>onSettings({...settings,
              presetId:settings.presetId===item.id?'forward':settings.presetId,presets:settings.presets.filter(preset=>preset.id!==item.id)})}/>:null}
          </View>)}
          <Button id="topics-template-new" icon="Plus" disabled={settings.presets.length>=8} onPress={()=>setEditor({id:'',name:'我的预设',body:preset.body})}>新建预设</Button>
        </View>
        <Button id="topics-content-preview" icon="FileText" onPress={()=>setDialog('preview')}>预览发送内容</Button>
      </ScrollView>
    </Dialog>:null}
    {editor?<TemplateEditor value={editor} canSave={Boolean(settings.presets.some(item=>item.id===editor.id)||settings.presets.length<8)} onClose={()=>setEditor(undefined)} onSave={save}/>:null}
    {dialog==='people'?<Dialog title="参与者对应" onClose={()=>setDialog('menu')} width={500} height={450}>
      <ScrollView contentContainerStyle={{padding:18,gap:12}}>
        {draft.people.map(person=><View key={person.key} style={{flexDirection:'row',gap:10,alignItems:'center'}}><Label>{person.name}</Label><Icon name="ArrowRight" size={14}/><Badge tone="info">{person.label}</Badge></View>)}
        {draft.unresolved.length?<><Label muted>以下称呼待确认，可在原文中编辑</Label>{draft.unresolved.map(name=><Label key={name} warning>{'@'+name}</Label>)}</>:null}
      </ScrollView>
    </Dialog>:null}
    {dialog==='preview'?<Dialog id="topics-final-content" title="发送预览" onClose={()=>setDialog('menu')} width={800} height={720}>
      <ScrollView contentContainerStyle={{padding:18,gap:14}}>
        <Label>{draft.text}</Label>
        {draft.rows.flatMap(row=>row.message.assets.filter(asset=>row.assetIds?.includes(asset.id)).map(asset=><TopicAsset key={row.key+asset.id}
          {...{client,asset,message:row.message}} topicId={row.topicId} contextOf={basket[row.topicId]?.contexts[row.message.id]} checked disabled onToggle={()=>undefined}/>))}
        {Object.values(requirements).map(item=><RequirementSelectedMaterial key={requirementKey(item.selection)} client={client} item={item}/>)}
        {Object.values(issues).map(item=><IssueOriginals key={item.issue.id} {...{client,item}} />)}
      </ScrollView>
    </Dialog>:null}
  </>;
}

function TemplateEditor({value,canSave,onSave,onClose}:{value:TopicTemplate;canSave:boolean;onSave(value:TopicTemplate):void;onClose():void}){
  const c=useColors(),[name,setName]=useState(value.name),[body,setBody]=useState(value.body),error=topicTemplateError(body);
  return <Dialog id="topics-template-editor" title="编辑说明预设" onClose={onClose} width={640} height={560}
    footer={<><Button onPress={onClose}>取消</Button><Button id="topics-template-save" variant="primary" disabled={!canSave||!name.trim()||name.length>40||Boolean(error)}
      onPress={()=>onSave({...value,name:name.trim(),body})}>保存预设</Button></>}>
    <ScrollView contentContainerStyle={{padding:18,gap:12}}>
      <Field id="topics-template-name" label="名称" value={name} onChange={setName}/>
      <View style={{flexDirection:'row',gap:7}}><Button onPress={()=>setBody(current=>current+'{{note}}')}>插入本次说明</Button><Button onPress={()=>setBody(current=>current+'{{materials}}')}>插入所选材料</Button></View>
      <TextInput testID="topics-template-body" accessibilityLabel="模板内容" value={body} onChangeText={setBody} multiline maxLength={12000}
        autoCapitalize="none" autoCorrect={false} style={{minHeight:220,maxHeight:340,padding:12,borderWidth:1,borderColor:c.border,borderRadius:6,color:c.foreground,fontSize:13,lineHeight:22,textAlignVertical:'top'}}/>
      {error?<Label warning>{error}</Label>:null}
    </ScrollView>
  </Dialog>;
}

export function TopicMaterialRows({client,basket,issues,requirements={},settings,locked,onEdit,onCopy,draft}:Props){
  const c=useColors(),[editing,setEditing]=useState('');
  return <View style={{gap:14}}>
    {draft.rows.map(row=><View key={row.key} testID={'topic-content-row-'+row.message.id} style={{gap:7,paddingLeft:12,borderLeftWidth:2,borderLeftColor:c.accent}}>
      <View style={{flexDirection:'row',alignItems:'center',gap:7}}>
        <View style={{flex:1}}><Label muted>{draft.conversation?row.speaker+' · '+row.time:'原文'}</Label></View>
        {row.edited?<Badge tone="info">已编辑</Badge>:null}
        <TopicIcon id={'topics-edit-'+row.message.id} icon={editing===row.key?'Check':'PenLine'} label={editing===row.key?'完成编辑':row.includeText===false?'补充文字':'编辑这段文字'} disabled={locked}
          onPress={()=>{if(row.includeText===false)onEdit(row.message,'');setEditing(current=>current===row.key?'':row.key);}}/>
        {row.edited?<TopicIcon id={'topics-reset-'+row.message.id} icon="RotateCcw" label="还原原文" disabled={locked} onPress={()=>onEdit(row.message,undefined)}/>:null}
      </View>
      {row.replyTo&&draft.conversation?<Label muted>{'回复 '+row.replyTo}</Label>:null}
      {editing===row.key?<>
        <TextInput testID={'topics-edit-text-'+row.message.id} accessibilityLabel="本次发送的文字" value={row.editedText===undefined?messageContent(row.message).body:row.editedText}
          onChangeText={text=>onEdit(row.message,text)} editable={!locked} multiline maxLength={TOPIC_TEXT_LIMIT} autoCapitalize="none" autoCorrect={false}
          style={{minHeight:90,maxHeight:240,padding:10,borderWidth:1,borderColor:c.border,borderRadius:6,color:c.foreground,fontSize:13,lineHeight:22,textAlignVertical:'top'}}/>
        {settings.identity==='alias'&&row.text!==(row.editedText===undefined?messageText(row.message):row.editedText)?<><Label muted>缩写预览</Label><Label>{row.text}</Label></>:null}
      </>:<MessagePartContent content={row.content} expandedInitially renderAsset={(id,width)=>{
        const asset=row.message.assets.find(item=>item.id===id);
        return asset?<TopicAsset key={id} {...{client,asset,message:row.message}} topicId={row.topicId}
          contextOf={basket[row.topicId]?.contexts[row.message.id]} tileWidth={Math.min(132,width||132)} checked disabled onToggle={()=>undefined}/>:null;
      }}/>}
      <View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
        {row.message.assets.filter(asset=>row.assetIds?.includes(asset.id)&&!row.content.quote?.assetIds.includes(asset.id)&&!flattenForwarded(row.content.forwarded).some(part=>part.assetIds.includes(asset.id))).map(asset=><TopicAsset key={asset.id} {...{client,asset,message:row.message}}
          topicId={row.topicId} contextOf={basket[row.topicId]?.contexts[row.message.id]} checked disabled onToggle={()=>undefined}/>)}
      </View>
    </View>)}
    {Object.values(basket).filter(item=>item.includeAnalysis).map(item=><View key={item.topic.id} style={{gap:6}}><Label muted>所选分析</Label><Label>{item.analysisText??(item.topic.lastAnswer||item.topic.summary)}</Label></View>)}
    {Object.values(issues).map(item=><CopyBlock key={item.issue.id} id={'tapd-material-'+item.issue.id}
      title={'TAPD · '+item.issue.number} locked={locked} original={issueMaterialText({...item,selection:{...item.selection,editedText:undefined}})}
      edited={item.selection.editedText} change={text=>onCopy?.('issue',item.issue.id,text)}>
      <Label>{issueMaterialText(item)}</Label><IssueOriginals {...{client,item}}/>
    </CopyBlock>)}
    {Object.values(requirements).map(item=><CopyBlock key={requirementKey(item.selection)} id={'requirement-material-'+item.requirement.id}
      title={'需求 #'+item.requirement.id} locked={locked}
      original={item.selection.body?[item.requirement.description,item.requirement.notes].filter(Boolean).join('\n'):undefined}
      edited={item.selection.editedText} change={text=>onCopy?.('requirement',requirementKey(item.selection),text)}>
      <RequirementSelectedMaterial client={client} item={item} includeMessages={false}/>
    </CopyBlock>)}
    {draft.error?<Label warning>材料内容暂不可用，请检查预设</Label>:null}
  </View>;
}

function IssueOriginals({client,item}:{client:TopicsClient;item:SelectedIssue}){
  const assets=issueAssets(item.issue).filter(asset=>item.selection.attachments.some(ref=>ref.id===asset.id&&ref.version===asset.version));
  return assets.length ? <View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
    {assets.map(asset=><TopicAsset key={asset.id} {...{client,asset}} issue={item.issue} checked disabled onToggle={()=>undefined}/>)}
  </View> : null;
}

function CopyBlock({id,title,original,edited,locked,children,change}:{id:string;title:string;original?:string;edited?:string;locked:boolean;
  children:React.ReactNode;change:(text:string|null|undefined)=>void}){
  const [edit,setEdit]=useState(false),c=useColors();
  return <View testID={id} style={{borderTopWidth:1,borderColor:c.border,gap:8,paddingTop:10}}>
    <View style={{flexDirection:'row',alignItems:'center',gap:5}}>
      <View style={{flex:1,minWidth:0}}><Label strong>{title}</Label></View>
      {edited!==undefined?<TopicIcon icon="RotateCcw" label="还原副本" onPress={()=>change(undefined)} disabled={locked}/>:null}
      {original!==undefined?<TopicIcon icon={edit?'Check':'PenLine'} label={edit?'完成副本编辑':'编辑发送副本'}
        onPress={()=>setEdit(!edit)} disabled={locked}/>:null}
      <TopicIcon icon="X" label="移除本条材料" disabled={locked} onPress={()=>change(null)}/>
    </View>
    {edit&&!locked?<Field label="本次发送副本" value={edited??original??''} onChange={change} multiline/>:children}
  </View>;
}
