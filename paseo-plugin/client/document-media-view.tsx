import {createElement,useCallback,useEffect,useRef,useState} from 'react';
import {ActivityIndicator,Image,Platform,Pressable,Text,View} from 'react-native';
import {ScrollView} from './native-components';
import {acquireDocumentMedia,evictDocumentMedia} from './document-media-reader';
import type {DocumentAsset,DocumentPage} from '../shared/document';
import {fileBytes} from './files-transfer-panel';
import {useWorkbenchLocale} from './i18n';

type Props={owner:string;workspaceId:string;instance:string;path:string;page:DocumentPage;call(request:Record<string,unknown>):Promise<any>;theme:any;foreground:boolean;onRetry():void};
export function DocumentMediaView({owner,workspaceId,instance,path,page,call,theme,foreground,onRetry}:Props){
  const zh=useWorkbenchLocale()==='zh-CN',c=theme.colors,media=page.media!,video=useRef<any>(null),request=useRef<ReturnType<typeof acquireDocumentMedia>|undefined>(undefined);
  const [uri,setUri]=useState(''),[offset,setOffset]=useState(0),[error,setError]=useState(''),[cancelled,setCancelled]=useState(false),[dimensions,setDimensions]=useState({width:0,height:0}),[area,setArea]=useState({width:600,height:400}),[zoom,setZoom]=useState<number|null>(null);
  const nativeVideo=media.kind==='video'&&Platform.OS!=='web';
  const bindVideo=useCallback((element:any)=>{if(!element&&video.current){video.current.pause?.();video.current.removeAttribute?.('src');video.current.load?.();}video.current=element;},[]);
  const stop=()=>{const element=video.current;if(element){element.pause?.();element.removeAttribute?.('src');element.load?.();}};
  useEffect(()=>{
    if(nativeVideo)return;let live=true;setUri('');setError('');setCancelled(false);setOffset(0);setDimensions({width:0,height:0});setZoom(null);
    try{
      const handle=acquireDocumentMedia({owner,workspaceId,instance,path,version:page.version,size:page.size,media},call as (r:Record<string,unknown>)=>Promise<DocumentAsset>,value=>{if(live)setOffset(value);});request.current=handle;
      void handle.result.then(value=>{if(live)setUri(value);}).catch(reason=>{if(!live)return;if(reason.name==='AbortError'){setCancelled(true);return;}
        setError(reason.code==='media_preview_limit'?(zh?`文件超过${media.kind==='image'?'图片 32':'视频 128'} MiB 预览范围，请使用下载。`:`Preview limit: ${media.kind==='image'?32:128} MiB. Use Download.`):reason.code==='media_cache_busy'?(zh?'已打开的媒体较多，请先关闭其他预览。':'Close another media preview first.'):reason.code==='file_source_changed'?(zh?'文件已变化，请刷新查看新版本。':'File changed. Refresh to preview the new version.'):zh?'无法读取媒体文件，请刷新重试。':'Unable to read this media. Refresh to retry.');
      });
      return()=>{live=false;stop();handle.release();if(request.current===handle)request.current=undefined;};
    }catch(reason){setError((reason as any).code==='media_preview_limit'?(zh?`文件超过${media.kind==='image'?'图片 32':'视频 128'} MiB 预览范围，请使用下载。`:`Preview limit: ${media.kind==='image'?32:128} MiB. Use Download.`):(zh?'暂时无法打开媒体预览，请重试。':'Media preview is unavailable. Retry.'));}
  },[owner,workspaceId,instance,path,page.version,page.size,media.kind,media.mime,call,nativeVideo,zh]);
  useEffect(()=>{if(!foreground)video.current?.pause?.();},[foreground]);
  useEffect(()=>{const web=globalThis as any;if(!web.addEventListener)return;const restore=(event:any)=>{if(event.persisted)onRetry();};web.addEventListener('pageshow',restore);return()=>web.removeEventListener('pageshow',restore);},[onRetry]);
  const button=(label:string,action:()=>void,disabled=false)=><Pressable key={label} accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={action} style={{minHeight:36,paddingHorizontal:9,paddingVertical:8,opacity:disabled?.4:1}}><Text style={{fontSize:12,color:c.foreground}}>{label}</Text></Pressable>;
  const failed=()=>{stop();request.current?.release();evictDocumentMedia(owner);setUri('');setError(media.kind==='image'?(zh?'无法显示这张图片，可能已损坏或当前客户端不支持此格式。可使用下载。':'This image is damaged or unsupported. Use Download.'):(zh?'当前浏览器无法解码此视频，可下载后用播放器打开。':'This browser cannot decode the video. Download it to play in another app.'));};
  const fit=dimensions.width&&dimensions.height?Math.min(1,Math.max(1,area.width-16)/dimensions.width,Math.max(1,area.height-16)/dimensions.height):1,scale=zoom??fit;
  const width=Math.max(1,(dimensions.width||area.width-16)*scale),height=Math.max(1,(dimensions.height||area.height-16)*scale);
  return <View testID="document-media-preview" style={{flex:1,minHeight:0}}>
    <View style={{flexDirection:'row',alignItems:'center',flexWrap:'wrap',paddingHorizontal:8,borderBottomWidth:1,borderColor:c.border}}>
      <Text numberOfLines={1} style={{fontSize:11,color:c.foregroundMuted,flexShrink:1,paddingVertical:8}}>{media.mime.split('/')[1].toUpperCase()} · {fileBytes(page.size)}{dimensions.width?` · ${dimensions.width} × ${dimensions.height}`:''}</Text>
      {media.kind==='image'&&uri?<View style={{flexDirection:'row',marginLeft:'auto',alignItems:'center'}}>{button(zh?'适应窗口':'Fit',()=>setZoom(null))}{button('−',()=>setZoom(Math.max(.01,scale/1.5)))}<Text style={{fontSize:11,color:c.foregroundMuted,minWidth:37,textAlign:'center'}}>{Math.round(scale*100)}%</Text>{button('+',()=>setZoom(Math.min(8,scale*1.5)))}{button('100%',()=>setZoom(1),!dimensions.width)}</View>:null}
    </View>
    <View style={{flex:1,minHeight:0}} onLayout={event=>{const {width,height}=event.nativeEvent.layout;if(width>0&&height>0)setArea({width,height});}}>
      {nativeVideo?<Text style={{padding:16,fontSize:12,color:c.foregroundMuted}}>{zh?'请使用电脑或手机 Web UI 播放此视频，也可下载原文件。':'Use desktop or mobile Web UI to play this video, or download it.'}</Text>:error||cancelled?<View testID="document-media-error" style={{padding:16,gap:8}}><Text style={{color:error?c.statusWarning:c.foregroundMuted,fontSize:12}}>{error||(zh?'已取消预览加载。':'Preview loading cancelled.')}</Text><View style={{alignSelf:'flex-start'}}>{button(zh?'重新加载':'Reload preview',onRetry)}</View></View>:!uri?<View testID="document-media-loading" style={{flex:1,alignItems:'center',justifyContent:'center',gap:10,padding:16}}><ActivityIndicator color={c.accent}/><Text style={{fontSize:12,color:c.foregroundMuted}}>{zh?'正在读取预览':'Loading preview'} · {fileBytes(offset)} / {fileBytes(page.size)}</Text>{button(zh?'取消加载':'Cancel loading',()=>{stop();request.current?.release();setCancelled(true);setUri('');})}</View>:media.kind==='image'?<ScrollView horizontal style={{flex:1}} contentContainerStyle={{minWidth:area.width}}><ScrollView style={{width:Math.max(area.width,width+16)}} contentContainerStyle={{minHeight:area.height,alignItems:'center',justifyContent:'center',padding:8}}>{Platform.OS==='web'?createElement('img',{src:uri,'data-testid':'document-image',alt:path.split('/').at(-1),draggable:false,style:{width,height,objectFit:'contain',display:'block'},onError:failed,onLoad:(event:any)=>{const image=event.currentTarget;if(image.naturalWidth>0&&image.naturalHeight>0)setDimensions({width:image.naturalWidth,height:image.naturalHeight});}}):<Image testID="document-image" accessibilityLabel={path.split('/').at(-1)} source={{uri}} resizeMode="contain" style={{width,height}} onError={failed} onLoad={event=>{const source=event.nativeEvent.source;if(source?.width>0&&source?.height>0)setDimensions({width:source.width,height:source.height});}}/>}</ScrollView></ScrollView>:<View style={{flex:1,minHeight:0,padding:8,justifyContent:'center'}}>
        {createElement('video',{ref:bindVideo,src:uri,controls:true,playsInline:true,preload:'metadata','data-testid':'document-video','aria-label':(zh?'预览视频 ':'Preview video ')+path.split('/').at(-1),style:{width:'100%',height:'100%',maxHeight:'100%',objectFit:'contain',backgroundColor:'#111'},onError:failed,onLoadedMetadata:(event:any)=>{const element=event.currentTarget||video.current;if(element?.videoWidth&&element?.videoHeight)setDimensions({width:element.videoWidth,height:element.videoHeight});}})}
      </View>}
    </View>
  </View>;
}
