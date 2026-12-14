import {useCallback,useEffect,useRef,useState} from 'react';
import {Pressable,Text,View} from 'react-native';
import {useRpc,type PluginWorkspacePanelProps} from '@getpaseo/plugin/client';
import {nativeFileRpc} from '../shared/native-file';
import {nativeDocumentRpc} from '../shared/native-document';
import {DocumentViewer} from './document-panel';
import {saveNativeFile} from './save-native-file';
import {usePanelForeground} from './foreground-activity';
import {useNativePreview} from './native-preview-state';
import type {NativeFileTarget} from './native-file-state';

/** Only the optional modern host boundary uses this structural type. No new runtime SDK imports. */
export type PreviewFilePanelProps={workspaceId:string;host:{id:string};theme:any;file:{path:string}};
export function PreviewFilePanel(props:PreviewFilePanelProps){return <NativePreview key={JSON.stringify([props.host.id,props.workspaceId,props.file.path])} theme={props.theme} target={{workspaceId:props.workspaceId,serverId:props.host.id,path:props.file.path,revision:0}}/>;}
export function NativePreviewPanel(props:PluginWorkspacePanelProps){const target=useNativePreview(props.host.id,props.workspaceId);return target?<NativePreview key={target.path+':'+target.revision} theme={props.theme} target={target}/>:<Text style={{padding:12,color:props.theme.colors.foregroundMuted}}>Select a file in Workbench.</Text>;}
function NativePreview({target,theme}:{target:NativeFileTarget;theme:any}){
  const [history,setHistory]=useState([target.path]),path=history.at(-1)!;
  return <View testID="native-html-panel" style={{flex:1,minHeight:0,backgroundColor:theme.colors.surface0}}>
    <SessionDocument key={path} target={{...target,path}} theme={theme}
      open={next=>setHistory(h=>[...h.slice(-31),next])}
      back={history.length>1?()=>setHistory(h=>h.slice(0,-1)):undefined}/>
  </View>;
}

function SessionDocument({target,theme,open,back}:{target:NativeFileTarget;theme:any;open(path:string):void;back?:()=>void}){
  const {serverId,workspaceId,path}=target,activity=usePanelForeground();
  const rpc=useRpc(nativeDocumentRpc),save=useRpc(nativeFileRpc),ref=useRef(rpc);ref.current=rpc;
  const [location,setLocation]=useState<{instance:string;path:string;prefix:string;external?:boolean}>();
  const [error,setError]=useState(''),[retry,setRetry]=useState(0);
  const call=useCallback(async(request?:Record<string,unknown>)=>{
    const response=await ref.current({workspaceId,path,request:request as any});
    if(!response.ok)throw Object.assign(Error(response.error?.message||'Preview unavailable'),{code:response.error?.code});
    return response.result as any;
  },[workspaceId,path]);
  useEffect(()=>{
    let live=true;
    void call().then(value=>{if(live)setLocation(value);},reason=>{if(live)setError(String(reason.message));});
    return ()=>{live=false;};
  },[call,retry]);
  if(!location)return <View style={{padding:12}}>
    <Text style={{color:theme.colors.foregroundMuted}}>{error||'…'}</Text>
    {error?<Pressable onPress={()=>{setError('');setRetry(n=>n+1);}}><Text style={{color:theme.colors.accent}}>↻</Text></Pressable>:null}
    {back?<Pressable onPress={back}><Text style={{color:theme.colors.accent}}>←</Text></Pressable>:null}
  </View>;
  const selection={hostWorkspaceId:workspaceId,workspaceId,scope:'session:'+serverId,instance:location.instance,
    path:location.path,projectConfig:'',workspaceName:workspaceId,directory:''};
  return <DocumentViewer selection={selection} selections={[]} theme={theme} activity={activity} ready capable call={call}
    native={{path,back,external:location.external,open:next=>open(location.prefix?location.prefix+'/'+next:next),
      download:()=>saveNativeFile(target,save,()=>{})}}/>;
}
