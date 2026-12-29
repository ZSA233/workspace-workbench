import {previewKind} from '../shared/preview-registry';
import {HtmlPreviewView} from './html-preview-view';
import {useCallback,useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {View,Text,Pressable,Platform} from 'react-native';
import {useRpc,type PluginWorkspacePanelProps,type PluginAgentPanelProps} from '@getpaseo/plugin/client';
import {useQuery} from '@tanstack/react-query';
import {projectBackendStatus} from '../shared/setup';
import {filesRpc} from '../shared/file-rpc';
import {Icon} from './native-components';
import {useWorkbenchLocale} from './i18n';
import {usePanelForeground} from './foreground-activity';
import {useDisplaySettings} from './use-display-settings';
import {useFileConnection,FileTransfers,fileBytes} from './files-transfer-panel';
import {createDocumentReader} from './document-reader';
import {markdownModel} from './markdown-model';
import type {MarkdownNavigation} from './markdown-navigation';
import {DocumentMarkdown} from './document-markdown';
import {DocumentMediaView} from './document-media-view';
import {DocumentSource} from './document-source';
import {backToFiles,documentKey,openDocument,useActiveDocument,useDocuments,type DocumentSelection} from './document-store';
import {DocumentHeader} from './document-header';
import {observerAccent} from './theme';
import {PreviewStatus} from './preview-status';
import {DocumentActions} from './document-actions';
type Props=PluginWorkspacePanelProps|PluginAgentPanelProps;
export function DocumentPanel(props:Props){
  const display=useDisplaySettings(),zh=useWorkbenchLocale()==='zh-CN';
  const selections=useDocuments(props.workspaceId),key=useActiveDocument(props.workspaceId),selection=selections.find(s=>documentKey(s)===key)||selections.at(-1),c=props.theme.colors;
  const last=useRef<DocumentSelection|undefined>(undefined);if(selection)last.current=selection;
  return <View testID="workbench-document-panel" style={{flex:1,minHeight:0,backgroundColor:c.surface0}}>
    {selection?<DocumentBody key={documentKey(selection)} {...props} display={display} selection={selection} selections={selections}/>:
      <View style={{padding:16,gap:12}}>
        <Text style={{color:c.foregroundMuted}}>{zh?'请选择要预览的文件。':'Select a file to preview.'}</Text>
        {last.current?<Pressable accessibilityRole="button" onPress={()=>backToFiles(last.current!)}>
          <Text style={{color:observerAccent(props.theme)}}>{zh?'← 返回文件':'← Back to files'}</Text>
        </Pressable>:null}
      </View>}
  </View>;
}
function DocumentBody({selection:s,selections,display,...props}:Props&Pick<ViewerProps,'selection'|'selections'|'display'>){
  const activity=usePanelForeground();
  const backend=useRpc(projectBackendStatus),rpc=useRpc(filesRpc),rpcRef=useRef(rpc);rpcRef.current=rpc;
  const call=useCallback(async(request:Record<string,unknown>)=>{const result=await rpcRef.current({projectConfig:s.projectConfig,request:request as any});if(!result.ok){const error=Object.assign(new Error(result.error?.message||'Read failed'),{code:result.error?.code});throw error;}return result.result as any;},[s.projectConfig]);
  const status=useQuery({queryKey:['document-backend',s.projectConfig],queryFn:()=>backend({projectConfig:s.projectConfig}),staleTime:1000});
  const ready=status.data?.state==='ready',capable=status.data?.readCapabilities?.documentPreviewProtocol===1;
  const transfers=useFileConnection(s.projectConfig,s.scope,ready,status.data?.readCapabilities?.downloadSelectionProtocol===1,activity.foreground,status.data?.readCapabilities?.fileReadWindowProtocol===1);
  return <DocumentViewer display={display} selection={s} selections={selections} theme={props.theme} activity={activity} transfers={transfers} status={status.data} call={call} ready={ready} capable={capable}/>;
}
type ViewerProps={
  display:ReturnType<typeof useDisplaySettings>;
  selection:DocumentSelection;selections:DocumentSelection[];theme:Props['theme'];activity:ReturnType<typeof usePanelForeground>;
  transfers?:ReturnType<typeof useFileConnection>;status?:{message?:string;readCapabilities?:{htmlPreviewProtocol?:number}};
  call(request:Record<string,unknown>):Promise<any>;ready:boolean;capable:boolean;
  native?:{path:string;external?:boolean;download():Promise<unknown>;open(path:string):void;back?:()=>void};
};
export function DocumentViewer({selection:s,selections,activity,transfers,status,call,ready,capable,native,theme,display}:ViewerProps){
  const zh=useWorkbenchLocale()==='zh-CN',c=theme.colors;
  const reader=useMemo(()=>createDocumentReader(s.scope+'\0'+documentKey(s),s,call),[s.scope,s.workspaceId,s.instance,s.path,call]);
  const state=useSyncExternalStore(reader.subscribe,reader.snapshot),page=state.page,media=page?.media;
  const [error,setError]=useState(''),[searchOpen,setSearchOpen]=useState(false);
  const [dimensions,setDimensions]=useState<{version:string;width:number;height:number}>();
  const navigation=useRef<MarkdownNavigation>(null);
  const kind=previewKind(s.path),html=kind==='html',md=kind==='markdown';
  const canShowHtml=html&&Platform.OS==='web'&&!page?.readOnly;
  const canShowMarkdown=md&&!['large_file','markdown_preview_limit','syntax_budget','unknown_language'].includes(state.reason||'');
  const alternate=page&&!page.binary&&(canShowMarkdown||canShowHtml||media?.mime==='image/svg+xml');
  const preview=!!(media&&page?.binary||alternate&&state.mode!=='source');
  const source=!!page&&!page.binary&&!preview;
  // The HTML snapshot already checks the source and every linked resource.
  const htmlSnapshot=html&&preview&&!media&&(!!native||status?.readCapabilities?.htmlPreviewProtocol===1);
  const markdown=useMemo(()=>state.markdown?markdownModel(state.markdown):undefined,[state.markdown]);
  const lines=useMemo(()=>source?state.text.split(/\r\n|\r|\n/):[],[source,state.text]);
  const maxLength=useMemo(()=>lines.reduce((max,line)=>Math.max(max,line.length),0),[lines]);
  const longLine=maxLength>12000,wrap=display.wrap||longLine;
  useEffect(()=>()=>reader.close(),[reader]);
  useEffect(()=>{if(ready&&capable)void reader.load();},[reader,ready,capable]);
  useEffect(()=>{
    if(!ready||!capable||!activity.foreground||htmlSnapshot)return;
    const timer=setInterval(()=>void reader.validate(),5000);
    return()=>clearInterval(timer);
  },[reader,ready,capable,activity.foreground,htmlSnapshot]);
  useEffect(()=>{
    if(md&&preview&&page&&!page.binary&&!state.markdown&&activity.foreground)void reader.highlight(1,true);
  },[reader,page?.version,state.revision,md,preview,state.markdown,activity.foreground]);
  const asset=useCallback((path:string,offset:number,version?:string)=>
    call({action:'document-asset',workspaceId:s.workspaceId,instance:s.instance,path,offset,version}),
    [call,s.workspaceId,s.instance]);
  const reload=useCallback(()=>{setError('');void reader.load(true);},[reader]);
  const onDimensions=useCallback((value:{width:number;height:number})=>setDimensions({version:page?.version||'',...value}),[page?.version]);
  const openLocal=useCallback((path:string)=>openDocument({...s,path}),[s]);
  const openLinkedFile=native?.external?undefined:native?native.open:openLocal;
  const downloadDisabled=!ready||!page||!!state.changed||!!native?.external;
  const download=()=>{
    if(downloadDisabled||!page)return;
    setError('');
    const work=native?native.download():transfers!.download(s.workspaceId,s.instance,[s.path],s.path.split('/').at(-1)!,{[s.path]:page.version});
    void work.catch(reason=>setError(String(reason.message||reason)));
  };
  const modeAction=alternate?{
    label:preview?zh?'源码':'Source':zh?'预览':'Preview',
    run:()=>{setSearchOpen(false);reader.setMode(preview?'source':'preview');},
  }:undefined;
  const find=source?()=>setSearchOpen(true):undefined;
  const loading=zh?'加载中…':'Loading…';
  const note=(text:string)=><Text style={{padding:12,color:c.foregroundMuted,fontSize:13}}>{text}</Text>;
  const button=(label:string,press:()=>void,disabled=false)=>
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={press}
      style={{paddingHorizontal:10,minHeight:38,justifyContent:'center',opacity:disabled?.4:1}}>
      <Text style={{color:observerAccent(theme),fontSize:13}}>{label}</Text>
    </Pressable>;
  function content(){
    if(!ready||!capable)return note(status?.message||(!ready?loading:
      zh?'请更新后端以启用文件预览':'Update the backend to enable file previews.'));
    if(!page)return state.error?<PreviewStatus testID="document-unavailable" zh={zh} colors={c}
      title={zh?'暂时无法读取文件':'Unable to read file'} detail={state.error}
      action={{label:zh?'重试':'Retry',run:reload}}/>:note(loading);
    if(media&&preview)return state.changed?null:
      <DocumentMediaView key={page.version+':'+state.revision} position={reader.position} owner={s.scope+'\0'+documentKey(s)}
        workspaceId={s.workspaceId} instance={s.instance} path={s.path} page={page} call={call} theme={theme}
        foreground={activity.foreground} download={downloadDisabled?undefined:download} onRetry={reload} onDimensions={onDimensions}/>;
    if(page.binary)return <PreviewStatus testID="document-binary" zh={zh} colors={c}
      title={zh?'暂不支持预览':'Preview unavailable'} detail={s.path.split('/').at(-1)+' · '+fileBytes(page.size)}
      download={downloadDisabled?undefined:download}/>;
    if(html&&preview){
      if(!native&&status?.readCapabilities?.htmlPreviewProtocol!==1)
        return note(zh?'请更新后端以启用 HTML 页面预览。':'Update the backend to enable HTML page preview.');
      return <HtmlPreviewView openSibling={openLinkedFile?name=>openLinkedFile(s.path.slice(0,s.path.lastIndexOf('/')+1)+name):undefined}
        source={native?{kind:'native',workspaceId:s.workspaceId,path:native.path}
          :{kind:'workbench',projectConfig:s.projectConfig,workspaceId:s.workspaceId,instance:s.instance,path:s.path}}
        version={page.version} revision={state.revision} onRefresh={reload} onStale={reader.validate} foreground={activity.foreground} theme={theme}/>;
    }
    if(!display.ready)return note(loading);
    if(md&&preview)return markdown?<DocumentMarkdown key={state.revision} document={markdown} position={reader.position}
      navigation={navigation} path={s.path} theme={theme} fontSize={display.fontSize} zh={zh} asset={asset} open={openLinkedFile}/>
      :state.error?null:note(zh?'正在排版…':'Rendering…');
    return <DocumentSource key={state.revision+':'+state.windowOffset} reader={reader} state={state} lines={lines} path={s.path}
      nativeHtml={!!native&&html} theme={theme} fontSize={display.fontSize} zh={zh} wrap={wrap}
      maxLength={maxLength} foreground={activity.foreground} searching={searchOpen} closeSearch={()=>setSearchOpen(false)}/>;
  }
  const warning=htmlSnapshot&&state.changed?error:state.changed?(zh?'文件已变化，请刷新查看新版本。':'File changed. Refresh to read the new version.'):error||state.error;
  return <View ref={activity.ref} style={{flex:1,minHeight:0}}>
    <DocumentHeader selection={s} selections={selections} theme={theme} downloadDisabled={downloadDisabled} onDownload={download}
      native={native} modeAction={modeAction} searching={searchOpen} find={source?()=>setSearchOpen(v=>!v):undefined} headings={preview?markdown?.headings:undefined}
      jump={anchor=>navigation.current?.go(anchor)}
      menu={close=><DocumentActions selection={s} theme={theme} zh={zh} state={state} display={display}
        native={!!native} external={!!native?.external} longLine={longLine} markdown={md&&!!preview}
        dimensions={dimensions} close={close} reload={reload} find={find} modeAction={modeAction}/>}/>
    {html&&Platform.OS!=='web'?note(zh?'此客户端可查看源码，页面预览请用 Web UI。':'Open the Web UI for page preview.'):null}
    {warning&&page?<View testID="document-warning" style={{flexDirection:'row',alignItems:'center',paddingHorizontal:10,paddingVertical:4,gap:7}}>
      <Icon name="Info" size={15} color={c.statusWarning}/>
      <Text selectable style={{flex:1,color:c.foreground,fontSize:12}}>{warning}</Text>
      {state.changed||state.error?button(zh?'刷新':'Refresh',reload,state.loading):null}
    </View>:null}
    {content()}
    {source&&page&&(state.windowIndex>0||!page.eof)?<View style={{flexDirection:'row',flexWrap:'wrap',alignItems:'center',borderTopWidth:1,borderColor:c.border}}>
      {state.windowIndex>0?button(zh?'上一段':'Previous section',()=>void reader.previous(),state.loading):null}
      {!page.eof?button(state.loading?loading:zh?'加载后续内容':'Load more',()=>void reader.more(),state.loading):null}
      <Text style={{color:c.foregroundMuted,fontSize:11}}>{zh?'已读取':'Read'} {fileBytes(page.nextOffset)} / {fileBytes(page.size)}</Text>
    </View>:null}
    {transfers?<FileTransfers hideWhenIdle store={transfers} theme={theme} foreground={activity.foreground}/>:null}
  </View>;
}
