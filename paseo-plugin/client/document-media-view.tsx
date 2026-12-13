import {previewBytes} from '../shared/preview-registry';
import {useCallback,useEffect,useRef,useState} from 'react';
import {ActivityIndicator,Image,Platform,Pressable,Text,View} from 'react-native';
import {ScrollView} from './native-components';
import {canStreamMp4,streamMp4} from './mp4-stream';
import {acquireDocumentMedia,evictDocumentMedia,mediaChunk} from './document-media-reader';
import type {DocumentPage} from '../shared/document';
import {fileBytes} from './files-transfer-panel';
import {useWorkbenchLocale} from './i18n';
import {DocumentPdfView} from './document-pdf-view';
import {DocumentMediaSurface} from './document-media-surface';

type Props={owner:string;workspaceId:string;instance:string;path:string;page:DocumentPage;call(request:Record<string,unknown>):Promise<any>;theme:any;foreground:boolean;onRetry():void;onDimensions?(value:{width:number;height:number}):void};
export function DocumentMediaView(props:Props){
  return props.page.media?.kind==='pdf'?<DocumentPdfView {...props}/>:<VisualMediaView {...props}/>;
}
function VisualMediaView({owner,workspaceId,instance,path,page,call,theme,foreground,onRetry,onDimensions}:Props){
  const zh=useWorkbenchLocale()==='zh-CN',c=theme.colors,media=page.media!,video=useRef<any>(null),request=useRef<ReturnType<typeof acquireDocumentMedia>|undefined>(undefined);
  const [uri,setUri]=useState(''),[offset,setOffset]=useState(0),[error,setError]=useState(''),[cancelled,setCancelled]=useState(false),[dimensions,setDimensions]=useState({width:0,height:0}),[area,setArea]=useState({width:600,height:400}),[zoom,setZoom]=useState<number|null>(null);
  const limit=previewBytes[media.kind]/1024/1024;
  const nativeVideo=media.kind==='video'&&Platform.OS!=='web';
  const stream=useRef<Awaited<ReturnType<typeof streamMp4>>|undefined>(undefined);
  const cancel=useRef<()=>void>(()=>{});
  const [fallback,setFallback]=useState(false);
  const bindVideo=useCallback((element:any)=>{if(!element&&video.current){video.current.pause?.();video.current.removeAttribute?.('src');video.current.load?.();}video.current=element;if(element)stream.current?.bind(element);},[]);
  const stop=()=>{const element=video.current;if(element){element.pause?.();element.removeAttribute?.('src');element.load?.();}};
  useEffect(()=>{
    if(nativeVideo)return;let live=true;setUri('');setError('');setCancelled(false);setOffset(0);setDimensions({width:0,height:0});setZoom(null);
    const target={owner,workspaceId,instance,path,version:page.version,size:page.size,media};
    const release=()=>{
      live=false;stream.current?.release();stream.current=undefined;
      request.current?.release();request.current=undefined;stop();
    };
    cancel.current=release;
    const failure=(reason:any)=>{
      if(!live)return;
      if(reason.name==='AbortError'){setCancelled(true);return;}
      if(['file_source_changed','workspace_instance_changed','media_response_invalid'].includes(reason.code)){
        setError(zh?'文件已变化，请刷新。':'File changed. Refresh to retry.');return;
      }
      if(reason.code==='media_preview_limit'){
        setError(zh?`文件超过${media.kind==='image'?'图片':'视频'} ${limit} MiB 预览范围，请使用下载。`:`Preview limit: ${limit} MiB. Use Download.`);return;
      }
      if(reason.code==='media_cache_busy'){
        setError(zh?'请先关闭其他媒体预览。':'Close another media preview first.');return;
      }
      setError(zh?'无法读取媒体文件，请刷新重试。':'Unable to read this media. Refresh to retry.');
    };
    if(!fallback&&canStreamMp4(media.mime,page.size)){
      const streamFailed=(reason:any)=>{
        if(!live)return;
        if(reason?.code)return failure(reason);
        if(page.size<=previewBytes.video)setFallback(true);
        else setError(zh?'该视频无法流式播放，请下载原文件。':'Unable to stream this video. Use Download.');
      };
      void streamMp4(page.size,n=>mediaChunk(target,call,n,true),streamFailed).then(session=>{
        if(!live){session.release();return;}
        stream.current=session;setUri(session.uri);
      },streamFailed);
    }else{
      try{
        const handle=acquireDocumentMedia(target,call,value=>{if(live)setOffset(value);});
        request.current=handle;
        void handle.result.then(value=>{if(live)setUri(value);},failure);
      }catch(reason){failure(reason);}
    }
    return release;
  },[owner,workspaceId,instance,path,page.version,page.size,media.kind,media.mime,call,nativeVideo,zh,fallback]);
  useEffect(()=>{if(!foreground)video.current?.pause?.();},[foreground]);
  useEffect(()=>{const web=globalThis as any;if(!web.addEventListener)return;const restore=(event:any)=>{if(event.persisted)onRetry();};web.addEventListener('pageshow',restore);return()=>web.removeEventListener('pageshow',restore);},[onRetry]);
  useEffect(()=>{if(dimensions.width>0&&dimensions.height>0)onDimensions?.(dimensions);},[dimensions.width,dimensions.height,onDimensions]);
  const button=(label:string,action:()=>void,disabled=false,display=label)=><Pressable key={label} accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={action} style={{minHeight:36,paddingHorizontal:9,paddingVertical:8,opacity:disabled?.4:1}}><Text style={{fontSize:12,color:c.foreground}}>{display}</Text></Pressable>;
  const failed=()=>{if(stream.current&&page.size<=previewBytes.video){setFallback(true);return;}stream.current?.release();stop();request.current?.release();evictDocumentMedia(owner);setUri('');setError(media.kind==='image'?(zh?'无法显示这张图片，可能已损坏或当前客户端不支持此格式。可使用下载。':'This image is damaged or unsupported. Use Download.'):(zh?'当前浏览器无法解码此视频，可下载后用播放器打开。':'This browser cannot decode the video. Download it to play in another app.'));};
  const fit=dimensions.width&&dimensions.height?Math.min(1,Math.max(1,area.width-16)/dimensions.width,Math.max(1,area.height-16)/dimensions.height):1,scale=zoom??fit;
  const width=Math.max(1,(dimensions.width||area.width-16)*scale),height=Math.max(1,(dimensions.height||area.height-16)*scale);
  return <View testID="document-media-preview" style={{flex:1,minHeight:0}}>
    <View style={{flex:1,minHeight:0}} onLayout={event=>{const {width,height}=event.nativeEvent.layout;if(width>0&&height>0)setArea({width,height});}}>
      {nativeVideo?<Text style={{padding:16,fontSize:12,color:c.foregroundMuted}}>{zh?'请使用电脑或手机 Web UI 播放此视频，也可下载原文件。':'Use desktop or mobile Web UI to play this video, or download it.'}</Text>:error||cancelled?<View testID="document-media-error" style={{padding:16,gap:8}}><Text style={{color:error?c.statusWarning:c.foregroundMuted,fontSize:12}}>{error||(zh?'已取消预览加载。':'Preview loading cancelled.')}</Text><View style={{alignSelf:'flex-start'}}>{button(zh?'重新加载':'Reload preview',onRetry)}</View></View>:!uri?<View testID="document-media-loading" style={{flex:1,alignItems:'center',justifyContent:'center',gap:10,padding:16}}><ActivityIndicator color={c.accent}/><Text style={{fontSize:12,color:c.foregroundMuted}}>{zh?'正在读取预览':'Loading preview'} · {fileBytes(offset)} / {fileBytes(page.size)}</Text>{button(zh?'取消加载':'Cancel loading',()=>{cancel.current();setCancelled(true);setUri('');})}</View>:Platform.OS==='web'?<DocumentMediaSurface key={uri} uri={uri} path={path} kind={media.kind==='video'?'video':'image'} dimensions={dimensions} area={area} theme={theme} foreground={foreground} bindVideo={bindVideo} onDimensions={setDimensions} onError={failed}/>:<ScrollView horizontal style={{flex:1}} contentContainerStyle={{minWidth:area.width}}><ScrollView style={{width:Math.max(area.width,width+16)}} contentContainerStyle={{minHeight:area.height,alignItems:'center',justifyContent:'center',padding:8}}><Image testID="document-image" accessibilityLabel={path.split('/').at(-1)} source={{uri}} resizeMode="contain" style={{width,height}} onError={failed} onLoad={event=>{const source=event.nativeEvent.source;if(source?.width>0&&source?.height>0)setDimensions({width:source.width,height:source.height});}}/></ScrollView></ScrollView>}
      {Platform.OS!=='web'&&media.kind==='image'&&uri&&!error&&!cancelled?<View testID="document-image-controls" style={{position:'absolute',bottom:8,right:8,flexDirection:'row',alignItems:'center',backgroundColor:c.surface1,borderRadius:4,borderWidth:1,borderColor:c.border,opacity:.96}}>
        {button(zh?'适应窗口':'Fit',()=>setZoom(null),false,zh?'适应':'Fit')}{button('−',()=>setZoom(Math.max(.01,scale/1.5)))}{button(zh?'原始尺寸（100%）':'Original size (100%)',()=>setZoom(1),!dimensions.width,`${Math.round(scale*100)}%`)}{button('+',()=>setZoom(Math.min(8,scale*1.5)))}
      </View>:null}
    </View>
  </View>;
}
