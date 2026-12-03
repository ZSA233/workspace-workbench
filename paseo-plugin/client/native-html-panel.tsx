import {useEffect,useMemo,useRef,useState} from 'react';
import {Platform,Pressable,Text,View} from 'react-native';
import {useRpc,type PluginWorkspacePanelProps} from '@getpaseo/plugin/client';
import {nativeFileRpc,type NativeFileDownload} from '../shared/native-file';
import {HTML_SOURCE_BYTES,htmlSourceText} from '../shared/html-preview';
import {CHAT_MEDIA_CHUNK_BYTES,type ChatMediaChunk} from '../shared/chat-media-limits';
import {HtmlPreviewView} from './html-preview-view';
import {saveNativeFile} from './save-native-file';
import {decode} from './file-bytes';
import {ScrollView} from './native-components';
import {useWorkbenchLocale} from './i18n';
import {usePanelForeground} from './foreground-activity';
import {useNativeHtml} from './native-html-state';
import type {NativeFileTarget} from './native-file-state';

/** Only the optional modern host boundary uses this structural type. No new runtime SDK imports. */
export type HtmlFilePanelProps={workspaceId:string;host:{id:string};theme:any;file:{path:string;size:number;readText():Promise<string>;readBytes?():Promise<Uint8Array>}};
export function HtmlFilePanel(props:HtmlFilePanelProps){return <NativeHtmlBody theme={props.theme} target={{workspaceId:props.workspaceId,serverId:props.host.id,path:props.file.path,revision:0}} file={props.file}/>;}
export function NativeHtmlPanel(props:PluginWorkspacePanelProps){const target=useNativeHtml(props.host.id,props.workspaceId);return target?<NativeHtmlBody key={target.path+':'+target.revision} theme={props.theme} target={target}/>:<Text style={{padding:12,color:props.theme.colors.foregroundMuted}}>Select an HTML file in Workbench.</Text>;}
function NativeHtmlBody({target,theme,file}:{target:NativeFileTarget;theme:any;file?:HtmlFilePanelProps['file']}){
  const zh=useWorkbenchLocale()==='zh-CN',c=theme.colors,activity=usePanelForeground(),rpc=useRpc(nativeFileRpc),rpcRef=useRef(rpc);rpcRef.current=rpc;
  const [mode,setMode]=useState<'preview'|'source'>(Platform.OS==='web'?'preview':'source'),[revision,setRevision]=useState(0),[source,setSource]=useState(''),[error,setError]=useState(''),[saving,setSaving]=useState(false);
  const key=JSON.stringify([target.workspaceId,target.path]),selected=useMemo(()=>({workspaceId:target.workspaceId,path:target.path}),[key]);
  useEffect(()=>{if(mode!=='source')return;let live=true;setSource('');setError('');
    void(async()=>{
      if(file){if(file.size>HTML_SOURCE_BYTES)throw Error(zh?'源码超过 2 MiB，请下载查看。':'Source exceeds 2 MiB. Download to read it.');if(file.readBytes){const bytes=await file.readBytes();if(bytes.length>HTML_SOURCE_BYTES)throw Error('Source exceeds 2 MiB. Download to read it.');return htmlSourceText(bytes);}return file.readText();}
      const info=await rpcRef.current({...selected,action:'download',offset:0}) as NativeFileDownload;
      if(info.size>HTML_SOURCE_BYTES)throw Error(zh?'源码超过 2 MiB，请下载查看。':'Source exceeds 2 MiB. Download to read it.');
      const bytes=new Uint8Array(info.size);
      for(let offset=0;offset<info.size;offset+=CHAT_MEDIA_CHUNK_BYTES){if(!live)return '';const chunk=await rpcRef.current({...selected,action:'chunk',offset,revision:info.revision}) as ChatMediaChunk;const part=decode(chunk.base64);if(chunk.offset!==offset||chunk.revision!==info.revision||part.length!==Math.min(CHAT_MEDIA_CHUNK_BYTES,info.size-offset))throw Error('File changed; refresh');bytes.set(part,offset);}
      return htmlSourceText(bytes);
    })().then(text=>{if(live)setSource(text);}).catch(error=>{if(live)setError(String(error.message));});return()=>{live=false;};
  },[selected,mode,revision,file,zh]);
  const button=(label:string,fn:()=>void,disabled=false)=><Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={fn} style={{padding:9,opacity:disabled?.4:1}}><Text style={{color:c.foreground,fontSize:12}}>{label}</Text></Pressable>;
  const download=()=>{setSaving(true);setError('');void saveNativeFile(target,input=>rpcRef.current(input),()=>{}).catch(error=>setError(String(error.message))).finally(()=>setSaving(false));};
  return <View testID="native-html-panel" ref={activity.ref} style={{flex:1,minHeight:0,backgroundColor:c.surface0}}>
    <View style={{flexDirection:'row',alignItems:'center',borderBottomWidth:1,borderColor:c.border}}><Text numberOfLines={1} style={{flex:1,minWidth:0,padding:8,color:c.foreground,fontSize:12}}>{target.path.split('/').at(-1)}</Text>{button(mode==='preview'?(zh?'源码':'Source'):(zh?'预览':'Preview'),()=>setMode(mode==='preview'?'source':'preview'))}{button(zh?'刷新':'Refresh',()=>setRevision(v=>v+1))}{button(zh?'下载':'Download',download,saving)}</View>
    {error?<Text selectable style={{padding:8,color:c.statusWarning,fontSize:12}}>{error}</Text>:null}
    {Platform.OS!=='web'?<Text style={{padding:8,color:c.foregroundMuted,fontSize:12}}>{zh?'请在电脑、手机 Web UI 或 Pocket 中预览页面。':'Use desktop/mobile Web UI or Pocket for page preview.'}</Text>:null}
    {mode==='preview'?<HtmlPreviewView source={{kind:'native',...selected}} revision={revision} onRefresh={()=>setRevision(v=>v+1)} foreground={activity.foreground} theme={theme}/>:<ScrollView style={{flex:1}}><Text testID="native-html-source" selectable style={{padding:10,color:c.foreground,fontSize:12,fontFamily:'monospace'}}>{source||(!error?'Loading…':'')}</Text></ScrollView>}
  </View>;
}
