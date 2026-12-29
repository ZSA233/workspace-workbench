import {createElement,useCallback,useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {ActivityIndicator,Pressable,Text,View} from 'react-native';
import {Icon} from '../native-components';
import {connectMediaGestures} from '../media-gestures';
import {adjustedMedia,constrainMedia,fittedMedia,mediaFit,zoomMedia,type MediaGeometry,type MediaTransform} from '../media-geometry';
import {MediaZoom} from './media-zoom';
import {DialogOverlay} from './dialog-overlay';

type Props={
  id?:string;zh?:boolean;title:string;name:string;uri?:string;alt?:string;onClose():void;onError?():void;
  index?:number;count?:number;onChange?(index:number):void;
  action?:{label:string;run():void};
};

const white='#f5f6f8';
const colors={foreground:white,surface0:'#121416',accent:'#68bbff'};
function control(label:string,content:ReactNode,run:()=>void,disabled=false){
  return <Pressable accessibilityRole="button" accessibilityLabel={label} {...{title:label}} onPress={run} disabled={disabled}
    style={({hovered,pressed}:any)=>({minWidth:38,minHeight:40,paddingHorizontal:6,alignItems:'center',justifyContent:'center',
      borderRadius:8,opacity:disabled?.35:1,backgroundColor:pressed?'#ffffff30':hovered?'#ffffff18':'transparent'})}>
    {typeof content==='string'?<Text style={{color:white,fontSize:13}}>{content}</Text>:content}
  </Pressable>;
}
const icon=(name:string)=><Icon name={name} size={19} color={white}/>;

/** Web only. The enclosing dialog owns focus, Escape and restoration of its
 * parent. The caller keeps ownership of the original bytes and selection. */
export function ImageLightbox(props:Props){
  return <DialogOverlay onClose={props.onClose}>{container=>
    <View ref={container} testID={props.id} role="dialog" aria-modal={true} accessibilityLabel={props.title}
      accessibilityViewIsModal style={{flex:1,minHeight:0,backgroundColor:'#0d1013'}}>
      <LightboxPage key={props.index??0} {...props}/>
    </View>}
  </DialogOverlay>;
}

function LightboxPage({zh=true,name,uri,alt,onClose,onError,action,index=0,count=1,onChange}:Props){
  const surface=useRef<any>(null),geometry=useRef<MediaGeometry>({width:0,height:0,contentWidth:0,contentHeight:0});
  const transform=useRef(fittedMedia(geometry.current)),[view,setView]=useState(transform.current);
  const [loaded,setLoaded]=useState(false),[failed,setFailed]=useState(false);
  const frame=useRef<number|null>(null),close=useRef(onClose);
  close.current=onClose;
  const change=useCallback((next:MediaTransform)=>{
    transform.current=next;
    if(frame.current===null)frame.current=(globalThis as any).requestAnimationFrame(()=>{
      frame.current=null;setView(transform.current);
    });
  },[]);
  const resize=useCallback(()=>{
    const box=surface.current?.getBoundingClientRect();
    if(!box)return;
    geometry.current={...geometry.current,width:box.width,height:box.height};
    change(constrainMedia(transform.current,geometry.current));
  },[change]);
  useLayoutEffect(()=>{
    const node=surface.current;
    if(!node)return;
    const win=node.ownerDocument.defaultView;
    const observer=new win.ResizeObserver(resize);
    observer.observe(node);resize();
    const controls=connectMediaGestures(node,{
      geometry:()=>geometry.current,get:()=>transform.current,change,backdrop:()=>close.current(),
    });
    const focus=win.requestAnimationFrame(()=>node.focus({preventScroll:true}));
    return()=>{
      win.cancelAnimationFrame(focus);
      observer.disconnect();controls.dispose();
      if(frame.current!==null)win.cancelAnimationFrame(frame.current);
      frame.current=null;
    };
  },[change,resize]);
  useEffect(()=>{
    const doc=surface.current?.ownerDocument;
    if(!doc)return;
    const key=(e:any)=>{
      if(e.defaultPrevented||e.ctrlKey||e.altKey||e.metaKey||e.shiftKey||!onChange)return;
      const next=index+(e.key==='ArrowRight'?1:e.key==='ArrowLeft'?-1:0);
      if(next!==index&&next>=0&&next<count){e.preventDefault();e.stopPropagation();onChange(next);}
    };
    doc.addEventListener('keydown',key);
    return()=>doc.removeEventListener('keydown',key);
  },[index,count,onChange]);
  const g=geometry.current,fit=mediaFit(g),adjusted=adjustedMedia(view,g);
  const zoom=(scale:number)=>change(zoomMedia(transform.current,g,scale,{x:g.width/2,y:g.height/2}));
  const imageLoaded=(e:any)=>{
    const {naturalWidth:contentWidth,naturalHeight:contentHeight}=e.currentTarget;
    if(!contentWidth||!contentHeight)return;
    geometry.current={...geometry.current,contentWidth,contentHeight,upscale:true};
    // Publish the initial fit and visibility together. A deferred wheel frame
    // would otherwise briefly show a large picture at its intrinsic size.
    resize();
    setView(transform.current);
    setLoaded(true);
  };
  const left=(g.width-g.contentWidth*view.scale)/2+view.x,top=(g.height-g.contentHeight*view.scale)/2+view.y;
  return <View testID="image-lightbox" style={{flex:1,minHeight:0}}>
    <Pressable accessibilityLabel={zh?'关闭浮层':'Dismiss overlay'} tabIndex={-1} onPress={onClose} style={{position:'absolute',inset:0}}/>
    <View style={{pointerEvents:'box-none',flexDirection:'row',alignItems:'center',paddingHorizontal:10,paddingVertical:2,gap:6}}>
      <Text numberOfLines={1} selectable style={{flex:1,minWidth:0,fontSize:14,fontWeight:'500',color:white}}>{name}</Text>
      {action?control(action.label,action.label,action.run):null}
      {control(zh?'关闭':'Close',icon('X'),onClose)}
    </View>
    {createElement('div',{ref:surface,tabIndex:0,'data-testid':'lightbox-surface','aria-label':zh?'图片预览':'Image preview',
      'data-media-scale':view.scale,'data-media-x':view.x,'data-media-y':view.y,
      style:{position:'relative',flex:'1 1 0%',minHeight:0,overflow:'hidden',overscrollBehavior:'contain',touchAction:'none',userSelect:'none',outline:'none',cursor:'zoom-out'}},
      uri&&!failed?createElement('img',{alt:alt??name,src:uri,draggable:false,onLoad:imageLoaded,onError:()=>{setFailed(true);onError?.();},
        style:{position:'absolute',left:0,top:0,width:g.contentWidth||1,height:g.contentHeight||1,maxWidth:'none',maxHeight:'none',display:'block',
          visibility:loaded?'visible':'hidden',transformOrigin:'0 0',transform:`translate3d(${left}px,${top}px,0) scale(${view.scale})`,cursor:adjusted?'grab':'zoom-in'}}):null,
      !loaded||failed?<View style={{flex:1,height:'100%',alignItems:'center',justifyContent:'center'}}>
        {failed?<Text style={{color:white}}>{zh?'图片无法显示':'Image unavailable'}</Text>:<ActivityIndicator color={white}/>}
      </View>:null)}
    <View style={{pointerEvents:'box-none',minHeight:48,flexDirection:'row',alignItems:'center',justifyContent:'center',flexWrap:'wrap',paddingVertical:4}}>
      {onChange&&count>1?<>
        {control(zh?'上一张':'Previous image',icon('ChevronLeft'),()=>onChange(index-1),index===0)}
        <Text style={{color:white,fontSize:13,paddingHorizontal:4}}>{index+1} / {count}</Text>
        {control(zh?'下一张':'Next image',icon('ChevronRight'),()=>onChange(index+1),index+1>=count)}
        <View style={{width:1,height:16,backgroundColor:'#ffffff40',marginHorizontal:5}}/>
      </>:null}
      {loaded&&!failed?<MediaZoom colors={colors} scale={view.scale} fit={fit} automatic={view.automatic}
        zh={zh} reset={()=>change(fittedMedia(g))} zoom={zoom}/>:null}
    </View>
  </View>;
}
