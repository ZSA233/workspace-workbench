import {createElement,useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {ImageLightbox} from './components/image-lightbox';
import {MediaZoom} from './components/media-zoom';
import type {ReadingPosition} from './document-reader';
import {mediaFit,mediaFocus,restoreMedia,constrainMedia,fittedMedia,adjustedMedia,zoomMedia,type MediaGeometry,type MediaTransform} from './media-geometry';
import {connectMediaGestures} from './media-gestures';
import {DocumentVideoControls} from './document-video-controls';
import {useWorkbenchLocale} from './i18n';

type Props={position:ReadingPosition;streamed:boolean;uri:string;path:string;kind:'image'|'video';dimensions:{width:number;height:number};area:{width:number;height:number};theme:any;foreground:boolean;bindVideo(element:any):void;onDimensions(value:{width:number;height:number}):void;onError():void};
/** Browser-only media surface. Source bytes and their leases stay with DocumentMediaView. */
export function DocumentMediaSurface(props:Props){
  const zh=useWorkbenchLocale()==='zh-CN',root=useRef<any>(null),video=useRef<any>(null),frame=useRef<any>(null),alive=useRef(true),gesture=useRef<ReturnType<typeof connectMediaGestures>|undefined>(undefined),[fullscreen,setFullscreen]=useState(false);
  const geometry=useRef<MediaGeometry>({width:props.area.width,height:props.area.height,contentWidth:props.dimensions.width,contentHeight:props.dimensions.height,upscale:props.kind==='video'}),current=useRef<MediaTransform>(fittedMedia(geometry.current)),[view,setView]=useState(current.current);
  const [expanded,setExpanded]=useState(false);
  const resume=useRef(props.position.image),position=props.position;
  const bindVideo=useCallback((element:any)=>{video.current=element;props.bindVideo(element);},[props.bindVideo]);
  const change=useCallback((next:MediaTransform)=>{current.current=next;if(frame.current!==null)return;const web=globalThis as any;frame.current=(web.requestAnimationFrame||((fn:()=>void)=>setTimeout(fn,16)))(()=>{frame.current=null;if(alive.current)setView(current.current);});},[]);
  const reset=useCallback(()=>change(fittedMedia(geometry.current)),[change]);
  useLayoutEffect(()=>{
    const box=root.current?.getBoundingClientRect?.();geometry.current={width:box?.width||props.area.width,height:box?.height||props.area.height,contentWidth:props.dimensions.width,contentHeight:props.dimensions.height,upscale:props.kind==='video'};
    if(resume.current&&props.dimensions.width&&props.dimensions.height&&geometry.current.width&&geometry.current.height){
      change(restoreMedia(resume.current,geometry.current));resume.current=undefined;
    }else change(constrainMedia(current.current,geometry.current));
  },[props.area.width,props.area.height,props.dimensions.width,props.dimensions.height,props.kind,change]);
  useLayoutEffect(()=>{
    if(props.kind==='image'&&geometry.current.contentWidth&&!resume.current)
      position.image=mediaFocus(current.current,geometry.current);
  },[position,props.kind,view]);
  useEffect(()=>{
    alive.current=true;const node=root.current;if(!node)return;
    const controls=connectMediaGestures(node,{geometry:()=>geometry.current,get:()=>current.current,change,video:props.kind==='video',fullscreen:()=>!!video.current&&(node.ownerDocument?.fullscreenElement===video.current||video.current.webkitDisplayingFullscreen),tap:()=>{const v=video.current;if(!v)return;if(v.paused)void v.play().catch(()=>{});else v.pause();}});gesture.current=controls;
    return()=>{alive.current=false;controls.dispose();gesture.current=undefined;const web=globalThis as any;if(frame.current!==null)(web.cancelAnimationFrame||clearTimeout)(frame.current);frame.current=null;};
  },[props.kind,change]);
  useEffect(()=>{if(!props.foreground){gesture.current?.cancel();setExpanded(false);}},[props.foreground]);
  useEffect(()=>{
    const node=video.current,doc=root.current?.ownerDocument;if(!node||!doc)return;
    const update=()=>{setFullscreen(doc.fullscreenElement===node||!!node.webkitDisplayingFullscreen);reset();};
    doc.addEventListener('fullscreenchange',update);node.addEventListener('webkitbeginfullscreen',update);node.addEventListener('webkitendfullscreen',update);
    return()=>{doc.removeEventListener('fullscreenchange',update);node.removeEventListener('webkitbeginfullscreen',update);node.removeEventListener('webkitendfullscreen',update);};
  },[props.kind,reset]);
  const zoom=(scale:number)=>change(zoomMedia(current.current,geometry.current,scale,{x:geometry.current.width/2,y:geometry.current.height/2}));
  const full=()=>{const element=video.current;if(!element)return;gesture.current?.cancel();reset();element.controls=true;try{const result=element.requestFullscreen?.()||element.webkitEnterFullscreen?.();result?.catch?.(()=>{});}catch{/* The reset view retains the browser's own fullscreen control. */}};
  const adjusted=!view.automatic&&adjustedMedia(view,geometry.current),g=geometry.current,left=(g.width-g.contentWidth*view.scale)/2+view.x,top=(g.height-g.contentHeight*view.scale)/2+view.y;
  const transformed={position:'absolute',left:0,top:0,width:Math.max(1,g.contentWidth),height:Math.max(1,g.contentHeight),transformOrigin:'0 0',transform:`translate3d(${left}px,${top}px,0) scale(${view.scale})`,display:'block',userSelect:'none'};
  const rememberTime=(event:any)=>{
    const el=event.currentTarget;
    if(props.streamed||!el||!Number.isFinite(el.duration))return;
    position.videoTime=el.ended?0:el.currentTime;
  };
  const metadata=(event:any)=>{
    const el=event.currentTarget||video.current;
    if(!el?.videoWidth||!el.videoHeight)return;
    props.onDimensions({width:el.videoWidth,height:el.videoHeight});
    const time=position.videoTime;
    if(!props.streamed&&time&&time<el.duration)el.currentTime=time;
  };
  const colors=props.theme.colors;
  const imageName=props.path.split('/').at(-1)!;
  return createElement('div',{ref:root,'data-testid':'document-media-surface','data-media-scale':view.scale,'data-media-x':view.x,'data-media-y':view.y,tabIndex:0,'aria-label':zh?'媒体预览':'Media preview',style:{position:'relative',flex:'1 1 0%',minHeight:0,width:'100%',height:'100%',overflow:'hidden',touchAction:'none',overscrollBehavior:'contain',userSelect:'none',cursor:adjusted?'grab':'default',outlineOffset:-2,background:props.kind==='video'?'#111':undefined}},
    props.kind==='image'?createElement('img',{src:props.uri,'data-testid':'document-image',alt:props.path.split('/').at(-1),draggable:false,style:transformed,onError:props.onError,onLoad:(event:any)=>{const element=event.currentTarget;if(element.naturalWidth&&element.naturalHeight)props.onDimensions({width:element.naturalWidth,height:element.naturalHeight});}}):createElement('video',{ref:bindVideo,src:props.uri,controls:!adjusted||fullscreen,playsInline:true,preload:'metadata','data-testid':'document-video','aria-label':(zh?'预览视频 ':'Preview video ')+props.path.split('/').at(-1),style:!adjusted||fullscreen?{position:'absolute',left:fullscreen?0:8,top:fullscreen?0:8,width:fullscreen?'100%':'calc(100% - 16px)',height:fullscreen?'100%':'calc(100% - 16px)',objectFit:'contain',background:'#111'}:{...transformed,background:'#111'},onError:props.onError,onLoadedMetadata:metadata,onTimeUpdate:rememberTime,onSeeked:rememberTime,onPause:rememberTime}),
    (props.kind==='image'||adjusted)&&props.dimensions.width>0?
      createElement('div',{'data-testid':props.kind==='image'?'document-image-controls':'document-video-zoom-controls',
        'data-media-ui':'true',style:{position:'absolute',...(props.kind==='image'?{bottom:8}:{top:8}),right:8,
          display:'flex',alignItems:'center',background:colors.surface1,borderRadius:7,border:'1px solid '+colors.border,opacity:.97}},
        <MediaZoom colors={colors} scale={view.scale} fit={mediaFit(g)} automatic={view.automatic}
          reset={reset} zoom={zoom} zh={zh} fullscreen={props.kind==='image'?()=>setExpanded(true):undefined}/>):null,
    expanded&&props.kind==='image'?<ImageLightbox id="document-image-dialog" name={imageName} title={imageName}
      zh={zh} uri={props.uri} onClose={()=>setExpanded(false)}/>:null,
    props.kind==='video'&&adjusted&&!fullscreen?<DocumentVideoControls width={props.area.width} video={video.current} fullscreen={full}/>:null,
  );
}
