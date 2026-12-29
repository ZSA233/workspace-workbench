import {previewBytes} from '../shared/preview-registry';
import {useCallback,useEffect,useRef,useState} from 'react';
import {Image,Platform,View} from 'react-native';
import {PreviewStatus} from './preview-status';
import {ScrollView} from './native-components';
import {canStreamMp4,streamMp4} from './mp4-stream';
import {acquireDocumentMedia,evictDocumentMedia,mediaChunk} from './document-media-reader';
import type {DocumentPage} from '../shared/document';
import {fileBytes} from './files-transfer-panel';
import {useWorkbenchLocale} from './i18n';
import type {ReadingPosition} from './document-reader';
import {DocumentPdfView} from './document-pdf-view';
import {MediaZoom} from './components/media-zoom';
import {DocumentMediaSurface} from './document-media-surface';

type Props={position:ReadingPosition;owner:string;workspaceId:string;instance:string;path:string;page:DocumentPage;call(request:Record<string,unknown>):Promise<any>;theme:any;foreground:boolean;onRetry():void;download?():void;onDimensions?(value:{width:number;height:number}):void};
export function DocumentMediaView(props:Props){
  return props.page.media?.kind==='pdf'?<DocumentPdfView {...props}/>:<VisualMediaView {...props}/>;
}
function VisualMediaView({position,download,owner,workspaceId,instance,path,page,call,theme,foreground,onRetry,onDimensions}:Props){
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
        setError(zh?'文件已变化，请重新加载':'File changed. Reload to view it.');return;
      }
      if(reason.code==='media_preview_limit'){
        setError(zh?`文件超过${media.kind==='image'?'图片':'视频'} ${limit} MiB 预览范围`:`Preview limit · ${limit} MiB`);return;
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
        else setError(zh?'该视频无法流式播放':'Unable to stream this video.');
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
  const failed=()=>{
    if(stream.current&&page.size<=previewBytes.video){setFallback(true);return;}
    stream.current?.release();stop();request.current?.release();
    evictDocumentMedia(owner);setUri('');
    setError(media.kind==='image'
      ?zh?'图片损坏或格式不受支持':'Damaged or unsupported image'
      :zh?'当前浏览器无法解码此视频':'Unsupported video encoding');
  };
  const fit=dimensions.width&&dimensions.height
    ?Math.min(1,Math.max(1,area.width-16)/dimensions.width,Math.max(1,area.height-16)/dimensions.height):1;
  const scale=zoom??fit;
  const width=Math.max(1,(dimensions.width||area.width-16)*scale),height=Math.max(1,(dimensions.height||area.height-16)*scale);
  function content(){
    if(nativeVideo)return <PreviewStatus testID="document-native-video" colors={c} zh={zh} download={download}
      title={zh?'请在 Web UI 中播放此视频':'Play this video in the Web UI'}/>;
    if(error||cancelled)return <PreviewStatus testID="document-media-error" colors={c} zh={zh}
      title={error||(zh?'已取消加载':'Preview cancelled')} download={download}
      action={{label:zh?'重新加载':'Reload preview',run:onRetry}}/>;
    if(!uri)return <PreviewStatus testID="document-media-loading" colors={c} zh={zh} busy
      title={zh?'正在加载预览':'Loading preview'} detail={fileBytes(offset)+' / '+fileBytes(page.size)}
      action={{label:zh?'取消加载':'Cancel loading',run:()=>{cancel.current();setCancelled(true);setUri('');}}}/>;
    if(Platform.OS==='web')return <DocumentMediaSurface key={uri} position={position} streamed={!!stream.current}
      uri={uri} path={path} kind={media.kind==='video'?'video':'image'} dimensions={dimensions} area={area}
      theme={theme} foreground={foreground} bindVideo={bindVideo} onDimensions={setDimensions} onError={failed}/>;
    return <>
      <ScrollView horizontal style={{flex:1}} contentContainerStyle={{minWidth:area.width}}>
        <ScrollView style={{width:Math.max(area.width,width+16)}}
          contentContainerStyle={{minHeight:area.height,alignItems:'center',justifyContent:'center',padding:8}}>
          <Image testID="document-image" accessibilityLabel={path.split('/').at(-1)} source={{uri}} resizeMode="contain"
            style={{width,height}} onError={failed} onLoad={event=>{
              const source=event.nativeEvent.source;
              if(source?.width>0&&source?.height>0)setDimensions({width:source.width,height:source.height});
            }}/>
        </ScrollView>
      </ScrollView>
      <View testID="document-image-controls" style={{position:'absolute',bottom:8,right:8,flexDirection:'row',alignItems:'center',
        backgroundColor:c.surface1,borderRadius:6,borderWidth:1,borderColor:c.border,opacity:.96}}>
        <MediaZoom colors={c} zh={zh} scale={scale} fit={fit} automatic={zoom===null}
          reset={()=>setZoom(null)} zoom={value=>setZoom(Math.min(8,Math.max(Math.min(.01,fit),value)))}/>
      </View>
    </>;
  }
  return <View testID="document-media-preview" style={{flex:1,minHeight:0}} onLayout={event=>{
    const {width,height}=event.nativeEvent.layout;
    if(width>0&&height>0)setArea({width,height});
  }}>{content()}</View>;
}
