import {previewKind,previewBytes} from '../shared/preview-registry';
import {HtmlPreviewView} from './html-preview-view';
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {View,Text,Pressable,Platform} from 'react-native';
import {useRpc,type PluginWorkspacePanelProps,type PluginAgentPanelProps} from '@getpaseo/plugin/client';
import {useQuery} from '@tanstack/react-query';
import {projectBackendStatus} from '../shared/setup';
import {filesRpc} from '../shared/file-rpc';
import {FlatList,ScrollView,TextInput,copyText,Icon} from './native-components';
import {useWorkbenchLocale} from './i18n';
import {usePanelForeground} from './foreground-activity';
import {useDisplaySettings} from './use-display-settings';
import {useFileConnection,FileTransfers,fileBytes} from './files-transfer-panel';
import {createDocumentReader} from './document-reader';
import {DocumentMarkdown} from './document-markdown';
import {DocumentMediaView} from './document-media-view';
import {HighlightedCode} from './syntax';
import {backToFiles,documentKey,openDocument,useActiveDocument,useDocuments,type DocumentSelection} from './document-store';
import {DocumentHeader} from './document-header';
import {filePathTarget} from './file-paths';
import {FilePathActions} from './files-path-actions';
import {DocumentGutterStyle,DocumentLineNumber} from './document-source-gutter';
import {useDocumentCodeCopy} from './use-document-code-copy';
type Props=PluginWorkspacePanelProps|PluginAgentPanelProps;
export function DocumentPanel(props:Props){
  const selections=useDocuments(props.workspaceId),key=useActiveDocument(props.workspaceId),selection=selections.find(s=>documentKey(s)===key)||selections.at(-1),c=props.theme.colors;
  const last=useRef<DocumentSelection|undefined>(undefined);if(selection)last.current=selection;
  return <View testID="workbench-document-panel" style={{flex:1,minHeight:0,backgroundColor:c.surface0}}>
    {selection?<DocumentBody key={documentKey(selection)} {...props} selection={selection} selections={selections}/>:<View style={{padding:16,gap:12}}><Text style={{color:c.foregroundMuted}}>Select a file in Workspace Workbench → Files.</Text>{last.current?<Pressable accessibilityRole="button" onPress={()=>backToFiles(last.current!)}><Text style={{color:c.accent}}>← Back to files</Text></Pressable>:null}</View>}
  </View>;
}
function DocumentBody({selection:s,selections,...props}:Props&{selection:DocumentSelection;selections:DocumentSelection[]}){
  const activity=usePanelForeground();
  const backend=useRpc(projectBackendStatus),rpc=useRpc(filesRpc),rpcRef=useRef(rpc);rpcRef.current=rpc;
  const call=useCallback(async(request:Record<string,unknown>)=>{const result=await rpcRef.current({projectConfig:s.projectConfig,request:request as any});if(!result.ok){const error=Object.assign(new Error(result.error?.message||'Read failed'),{code:result.error?.code});throw error;}return result.result as any;},[s.projectConfig]);
  const status=useQuery({queryKey:['document-backend',s.projectConfig],queryFn:()=>backend({projectConfig:s.projectConfig}),staleTime:1000});
  const ready=status.data?.state==='ready',capable=status.data?.readCapabilities?.documentPreviewProtocol===1;
  const transfers=useFileConnection(s.projectConfig,s.scope,ready,status.data?.readCapabilities?.downloadSelectionProtocol===1,activity.foreground,status.data?.readCapabilities?.fileReadWindowProtocol===1);
  return <DocumentViewer selection={s} selections={selections} theme={props.theme} activity={activity} transfers={transfers} status={status.data} call={call} ready={ready} capable={capable}/>;
}
type ViewerProps={
  selection:DocumentSelection;selections:DocumentSelection[];theme:Props['theme'];activity:ReturnType<typeof usePanelForeground>;
  transfers?:ReturnType<typeof useFileConnection>;status?:{message?:string;readCapabilities?:{htmlPreviewProtocol?:number}};
  call(request:Record<string,unknown>):Promise<any>;ready:boolean;capable:boolean;
  native?:{path:string;external?:boolean;download():Promise<unknown>;open(path:string):void;back?:()=>void};
};
export function DocumentViewer({selection:s,selections,activity,transfers,status,call,ready,capable,native,...props}:ViewerProps){
  const zh=useWorkbenchLocale()==='zh-CN',c=props.theme.colors,display=useDisplaySettings();
  const reader=useMemo(()=>createDocumentReader(s.scope+'\0'+documentKey(s),s,call),[s.scope,s.workspaceId,s.instance,s.path,call]);
  const state=useSyncExternalStore(reader.subscribe,reader.snapshot),[error,setError]=useState(''),[search,setSearch]=useState(''),[match,setMatch]=useState(0),[visible,setVisible]=useState(0),[width,setWidth]=useState(800);
  const [searchOpen,setSearchOpen]=useState(false),[information,setInformation]=useState(false),[dimensions,setDimensions]=useState<{version:string;width:number;height:number}>();
  const kind=previewKind(s.path),html=kind==='html',md=kind==='markdown',media=state.page?.media,mode=state.mode||(md||media||html&&Platform.OS==='web'&&!state.page?.readOnly?'preview':'source'),mediaPreview=!!media&&(state.page?.binary||mode==='preview'),list=useRef<any>(null);
  const lines=useMemo(()=>state.text.split(/\r\n|\r|\n/),[state.text]);
  const maxLength=useMemo(()=>lines.reduce((max,line)=>Math.max(max,line.length),0),[lines]),longLine=maxLength>12000,wrap=display.wrap||longLine;
  const matches=useMemo(()=>{if(!search)return [];const q=search.toLocaleLowerCase();return lines.flatMap((code,i)=>code.toLocaleLowerCase().includes(q)?[i]:[]);},[lines,search]);
  const run=(work:()=>Promise<unknown>)=>{setError('');void work().catch(reason=>setError(String(reason.message||reason)));};
  useEffect(()=>()=>reader.close(),[reader]);
  useEffect(()=>{if(ready&&capable)void reader.load();},[reader,ready,capable]);
  useEffect(()=>{if(!ready||!capable||!activity.foreground)return;const timer=setInterval(()=>void reader.validate(),5000);return()=>clearInterval(timer);},[reader,ready,capable,activity.foreground]);
  const windowStart=state.startLine+Math.floor(visible/120)*120;
  useEffect(()=>{if(state.page&&!state.page.binary&&!mediaPreview&&!(html&&mode==='preview')&&activity.foreground)void reader.highlight(windowStart,md&&mode==='preview');},[reader,state.page?.version,state.revision,windowStart,md,mode,mediaPreview,activity.foreground]);
  useLayoutEffect(()=>{if(state.page&&list.current){list.current.scrollToOffset?.({offset:state.scroll,animated:false});setVisible(Math.max(0,Math.floor(state.scroll/(display.fontSize+8))));}},[state.page?.version,state.revision,state.windowOffset,mode]);
  const imageBudget=useMemo(()=>({bytes:0,versions:new Map<string,string>()}),[reader,state.page?.version]);
  const asset=useCallback(async(path:string,offset:number,version?:string)=>{const value=await call({action:'document-asset',workspaceId:s.workspaceId,instance:s.instance,path,offset,version});if(imageBudget.versions.get(path)!==value.version){if(imageBudget.bytes+value.size>previewBytes.markdownImages)throw Error(zh?'内嵌图片总量超限，请单独打开或下载。':'Inline images exceed the preview budget. Open or download the file.');imageBudget.bytes+=value.size;imageBudget.versions.set(path,value.version);}return value;},[call,s,imageBudget,zh]);
  const button=(label:string,press:()=>void,disabled=false)=><Pressable key={label} accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={press} style={{paddingHorizontal:9,paddingVertical:7,opacity:disabled?.4:1}}><Text style={{color:c.foreground,fontSize:12}}>{label}</Text></Pressable>;
  const reload=useCallback(()=>{setError('');void reader.load(true);},[reader]);
  const onDimensions=useCallback((value:{width:number;height:number})=>setDimensions({version:state.page?.version||'',...value}),[state.page?.version]);
  const openLinkedFile=native?.external?undefined:native?native.open:(path:string)=>openDocument({...s,path});
  const downloadDisabled=!ready||!state.page||state.changed;
  const download=()=>run(()=>native?native.download():transfers!.download(s.workspaceId,s.instance,[s.path],s.path.split('/').at(-1)!,state.page?{[s.path]:state.page.version}:undefined));
  const menu=(close:()=>void)=>{
    const item=(label:string,press:()=>void,disabled=false,keep=false)=><Pressable key={label} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled}} disabled={disabled} onPress={()=>{if(!keep)close();press();}} style={{minHeight:36,justifyContent:'center',paddingHorizontal:9,paddingVertical:8,opacity:disabled?.4:1}}><Text style={{color:c.foreground,fontSize:12}}>{label}</Text></Pressable>;
    return <>
      <FilePathActions paths={[filePathTarget(s.path,s.directory)]} theme={props.theme} zh={zh} layout="menu"/>
      {item(zh?'刷新':'Refresh',reload,state.loading)}
      {item(zh?'文件信息':'File information',()=>setInformation(value=>!value),false,true)}
      {information?<View testID="document-file-information" style={{padding:9,gap:5,backgroundColor:c.surface0}}>
        <Text selectable style={{color:c.foreground,fontSize:12}}>{s.path}</Text>
        <Text selectable style={{color:c.foregroundMuted,fontSize:11}}>{s.workspaceName}</Text>
        <Text selectable style={{color:c.foregroundMuted,fontSize:11}}>{state.page?fileBytes(state.page.size):'…'}{media?` · ${media.mime}`:state.page?` · ${state.page.encoding}`:''}{dimensions&&dimensions.version===state.page?.version?` · ${dimensions?.width} × ${dimensions?.height}`:''}{state.page?.readOnly?(zh?' · 只读':' · Read only'):''}</Text>
        {state.reason?<Text style={{color:c.foregroundMuted,fontSize:11}}>{['large_file','syntax_budget'].includes(state.reason)?(zh?'大文件：分段源码':'Large file: paged source'):state.reason==='markdown_preview_limit'?(zh?'排版超过预算，使用分段源码':'Preview budget exceeded: paged source'):state.reason==='unknown_language'?(zh?'纯文本':'Plain text'):(zh?'语法高亮暂不可用':'Highlighting unavailable')}</Text>:null}
        {state.continuation||longLine?<Text style={{color:c.foregroundMuted,fontSize:11}}>{state.continuation?(zh?'当前从长行中间继续':'Continuing a long line'):(zh?'超长行自动换行':'Long lines wrap automatically')}</Text>:null}
      </View>:null}
      {html||md||media?.mime==='image/svg+xml'?<View style={{borderTopWidth:1,borderColor:c.border}}>{item(mode==='preview'?(zh?'源码':'Source'):(zh?'预览':'Preview'),()=>reader.setView({mode:mode==='preview'?'source':'preview'}))}</View>:null}
      {!mediaPreview?<View style={{borderTopWidth:1,borderColor:c.border}}>
        {mode==='source'?item(zh?'查找':'Find in loaded source',()=>setSearchOpen(true)):null}
        {item(wrap?(zh?'不换行':'No wrap'):(zh?'自动换行':'Wrap'),()=>display.update({wrap:!display.wrap}),longLine,true)}
        <View style={{flexDirection:'row',alignItems:'center',paddingHorizontal:9}}><Text style={{color:c.foregroundMuted,fontSize:12,flex:1}}>{zh?'字号':'Font size'} · {display.fontSize}</Text>{button('A−',()=>display.update({fontSize:Math.max(12,display.fontSize-2)}),display.fontSize<=12)}{button('A+',()=>display.update({fontSize:Math.min(18,display.fontSize+2)}),display.fontSize>=18)}</View>
        {item(zh?'复制已加载源码':'Copy loaded source',()=>run(()=>copyText(state.text)),!state.page||state.page.binary,true)}
      </View>:null}
    </>;
  };
  const lineHeight=display.fontSize+8;
  const sourceRoot=useRef<any>(null);useDocumentCodeCopy(sourceRoot);
  const renderLine=({item:code,index}:{item:string;index:number})=><View testID="document-code-line" style={{flexDirection:'row',minHeight:lineHeight,backgroundColor:search&&code.toLocaleLowerCase().includes(search.toLocaleLowerCase())?c.surface2:undefined}}><DocumentLineNumber number={state.startLine+index} lineHeight={lineHeight} color={c.foregroundMuted}/><View testID="document-code-text" style={{...(wrap?{flex:1,minWidth:0}:{flexShrink:0})}}><HighlightedCode code={code} path={s.path} spans={state.tokens[String(state.startLine+index)]?.code===code?state.tokens[String(state.startLine+index)].spans:null} theme={props.theme} style={{fontSize:display.fontSize,lineHeight,...(Platform.OS==='web'?{whiteSpace:wrap?'pre-wrap':'pre',overflowWrap:'anywhere',tabSize:4} as any:{})}}/></View></View>;
  const source=<FlatList testID="document-source-lines" ref={list} style={{flex:1,minHeight:0,minWidth:0,...(Platform.OS==='web'?{overflowX:wrap?'hidden':'auto'} as any:{})}} data={lines} keyExtractor={(_,i)=>String(state.startLine+i)} renderItem={renderLine} initialNumToRender={50} maxToRenderPerBatch={35} windowSize={7} getItemLayout={wrap?undefined:(_,i)=>({length:lineHeight,offset:i*lineHeight,index:i})} onScroll={event=>{const offset=event.nativeEvent.contentOffset.y;if(offset!==reader.state.scroll)reader.setView({scroll:offset});if(!wrap)setVisible(Math.max(0,Math.floor(offset/lineHeight)));}} onViewableItemsChanged={useRef(({viewableItems}:any)=>{const first=viewableItems.find((item:any)=>item.index!=null);if(first)setVisible(first.index);}).current} scrollEventThrottle={120} onScrollToIndexFailed={({index})=>list.current?.scrollToOffset?.({offset:index*lineHeight,animated:false})}/>;
  return <View ref={activity.ref} style={{flex:1,minHeight:0}} onLayout={event=>setWidth(event.nativeEvent.layout.width)}>
    {native?<View style={{flexDirection:'row',alignItems:'center',borderBottomWidth:1,borderColor:c.border}}>
      {native.back?button(zh?'返回':'Back',native.back):null}
      <Text numberOfLines={1} style={{flex:1,minWidth:0,padding:8,color:c.foreground,fontSize:12}}>{s.path.split('/').at(-1)}</Text>
      {html||md||media?.mime==='image/svg+xml'?button(mode==='preview'?(zh?'源码':'Source'):(zh?'预览':'Preview'),()=>reader.setView({mode:mode==='preview'?'source':'preview'})):null}
      {button(zh?'刷新':'Refresh',reload,state.loading)}
      {native.external?<Text testID="external-preview-readonly" style={{padding:8,color:c.foregroundMuted,fontSize:12}}>{zh?'外部文件 · 只读':'External · Read only'}</Text>:button(zh?'下载':'Download',download,downloadDisabled)}
    </View>:<DocumentHeader selection={s} selections={selections} theme={props.theme} downloadDisabled={!!downloadDisabled} onDownload={download} onMenuOpen={()=>setInformation(false)} menu={menu}/>}
    {html&&Platform.OS!=='web'?<Text style={{padding:8,color:c.foregroundMuted,fontSize:12}}>{zh?'请在电脑、手机 Web UI 或 Pocket 中预览页面；当前可查看源码。':'Use desktop/mobile Web UI or Pocket for page preview; source is available here.'}</Text>:null}
    {searchOpen&&mode==='source'&&!mediaPreview?<View testID="document-search" style={{flexDirection:'row',alignItems:'center',gap:8,padding:6,borderBottomWidth:1,borderColor:c.border}}><TextInput autoFocus value={search} onChangeText={value=>{setSearch(value);setMatch(0);}} onKeyPress={event=>{if(event.nativeEvent.key==='Escape'){setSearchOpen(false);setSearch('');}}} placeholder={zh?'搜索已加载源码':'Find in loaded source'} style={{flex:1,minWidth:0,color:c.foreground,fontSize:12,borderWidth:1,borderColor:c.border,padding:5}}/>{button(`${matches.length?match%matches.length+1:0}/${matches.length} ↓`,()=>{if(matches.length){list.current?.scrollToIndex?.({index:matches[match%matches.length],animated:false});setMatch(v=>v+1);}},!matches.length)}<Pressable accessibilityRole="button" accessibilityLabel={zh?'关闭查找':'Close search'} onPress={()=>{setSearchOpen(false);setSearch('');}} style={{padding:8}}><Icon name="X" size={14} color={c.foregroundMuted}/></Pressable></View>:null}
    {error||state.error||state.changed?<Text selectable style={{padding:8,color:c.statusWarning,fontSize:12}}>{state.changed?(zh?'文件已变化，请刷新查看新版本。':'File changed. Refresh to read the new version.'):error||state.error}</Text>:null}
    {!ready||!capable?<Text style={{padding:12,color:c.foregroundMuted}}>{status?.message||(!capable&&ready?'Update the backend to enable the file viewer.':'Loading…')}</Text>:!state.page?<Text style={{padding:12,color:c.foregroundMuted}}>{state.error?(zh?'暂时无法读取文件，请重试。':'Unable to read this file. Refresh to retry.'):'Loading…'}</Text>:mediaPreview?state.changed?<View style={{flex:1}}/>:<DocumentMediaView key={state.page.version+":"+state.revision} owner={s.scope+"\0"+documentKey(s)} workspaceId={s.workspaceId} instance={s.instance} path={s.path} page={state.page} call={call} theme={props.theme} foreground={activity.foreground} onRetry={reload} onDimensions={onDimensions}/>:state.page.binary?<Text style={{padding:16,color:c.foregroundMuted}}>{state.page.readOnly?(zh?'内部二进制文件，不提供文本预览。':'Internal binary file; text preview is unavailable.'):(zh?'二进制文件，请使用下载。':'Binary file. Use Download.')}</Text>:html&&mode==='preview'?native||status?.readCapabilities?.htmlPreviewProtocol===1?<HtmlPreviewView openSibling={openLinkedFile?name=>openLinkedFile(s.path.slice(0,s.path.lastIndexOf('/')+1)+name):undefined} source={native?{kind:'native',workspaceId:s.workspaceId,path:native.path}:{kind:'workbench',projectConfig:s.projectConfig,workspaceId:s.workspaceId,instance:s.instance,path:s.path}} version={state.page.version} revision={state.revision} onRefresh={reload} foreground={activity.foreground} theme={props.theme}/>:<Text style={{padding:12,color:c.foregroundMuted}}>{zh?'请更新后端以启用 HTML 页面预览。':'Update the backend to enable HTML page preview.'}</Text>:mode==='preview'&&state.markdown?<ScrollView style={{flex:1}}><DocumentMarkdown nodes={state.markdown} path={s.path} theme={props.theme} fontSize={display.fontSize} asset={asset} open={openLinkedFile}/></ScrollView>:<>
      {mode==='preview'?<Text style={{padding:8,color:c.foregroundMuted,fontSize:12}}>{state.syntaxState==='plain'?(zh?'此文件使用源码模式。':'Source mode for this file.'):(zh?'正在生成 Markdown 预览…':'Rendering Markdown…')}</Text>:null}
      <View testID={native&&html?'native-html-source':undefined} ref={sourceRoot} style={{flex:1,minHeight:0,minWidth:0}}><DocumentGutterStyle/>{wrap||Platform.OS==='web'?source:<ScrollView horizontal style={{flex:1}} contentContainerStyle={{width:Math.max(width,maxLength*display.fontSize*.62+80),flex:1}}>{source}</ScrollView>}</View>
    </>}
    {state.page&&!mediaPreview&&!(html&&mode==='preview')&&(state.windowIndex>0||!state.page.eof)&&!(mode==='preview'&&state.markdown)?<View style={{flexDirection:'row',flexWrap:'wrap',alignItems:'center',borderTopWidth:1,borderColor:c.border}}>{state.windowIndex>0?button(zh?'上一段':'Previous section',()=>run(()=>reader.previous()),state.loading):null}{!state.page.eof?button(state.loading?'Loading…':zh?'加载后续内容':'Load more',()=>run(()=>reader.more()),state.loading):null}<Text style={{color:c.foregroundMuted,fontSize:11}}>{zh?'已读取':'Read'} {fileBytes(state.page.nextOffset)} / {fileBytes(state.page.size)}</Text></View>:null}
    {transfers?<FileTransfers hideWhenIdle store={transfers} theme={props.theme} foreground={activity.foreground}/>:null}
  </View>;
}
