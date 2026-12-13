import {createElement,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {View,Pressable,Text} from 'react-native';
import type {PDFDocumentProxy} from 'pdfjs-dist/build/pdf.min.mjs';
import {pdfLayout,clampZoom,wheelZoom,gap,type Layout} from './pdf-layout';
import {PdfSheet,textStyles} from './pdf-sheet';
import {PdfContents} from './pdf-contents';

const web=globalThis as any;
type Props={doc:PDFDocumentProxy;zh:boolean;colors:any};
type Anchor=ReturnType<Layout['anchor']>&{x:number;y:number};

export function PdfBook({doc,zh,colors:c}:Props){
  const area=useRef<any>(null),pending=useRef<Anchor|null>(null);
  const [size,setSize]=useState({width:0,height:0}),[scroll,setScroll]=useState({x:0,y:0});
  const [zoom,setZoom]=useState(1),[contents,setContents]=useState(false);
  const [ratios,setRatios]=useState(()=>new Map<number,number>());
  const layout=useMemo(()=>pdfLayout(doc.numPages,size.width,zoom,ratios),[doc,size.width,zoom,ratios]);
  const current=useRef(layout);
  // A short last page may not reach the top edge, even after a direct jump.
  const [jump,setJump]=useState<{n:number;y:number}>();
  const number=jump?.y===scroll.y?jump.n:
    scroll.y>0&&scroll.y+size.height>=layout.total-1?doc.numPages:
    layout.at(scroll.y+Math.min(size.height*.3,layout.height(layout.at(scroll.y+gap))*.5));
  const sync=useCallback(()=>{
    const el=area.current;
    if(!el)return;
    const x=el.scrollLeft,y=el.scrollTop;
    setJump(prev=>prev?.y===y?prev:undefined);
    setScroll({x,y});
  },[]);
  const capture=useCallback((x:number,y:number)=>{
    const el=area.current;
    if(!el||pending.current)return;
    pending.current={...current.current.anchor(el.scrollLeft+x,el.scrollTop+y),x,y};
  },[]);
  const measure=useCallback((n:number,ratio:number)=>{
    if(Math.abs(current.current.height(n)/current.current.width-ratio)<.00001)return;
    capture(0,gap);
    setRatios(prev=>new Map(prev).set(n,ratio));
  },[capture]);
  const magnify=useCallback((next:number,x?:number,y?:number)=>{
    const el=area.current;
    if(!el||next===current.current.zoom)return;
    capture(x??el.clientWidth/2,y??el.clientHeight/2);
    setZoom(next);
  },[capture]);

  useLayoutEffect(()=>{
    current.current=layout;
    const point=pending.current,el=area.current;
    pending.current=null;
    if(point&&el){
      el.scrollLeft=layout.left+layout.width*point.u-point.x;
      el.scrollTop=layout.top(point.n)+layout.height(point.n)*point.v-point.y;
      sync();
    }
  },[layout,sync]);
  useLayoutEffect(()=>{
    const el=area.current;
    let width=0;
    const resize=()=>{
      const next=el.clientWidth;
      if(!next)return;
      if(width&&next!==width)capture(width/2,gap);
      width=next;
      setSize({width,height:el.clientHeight});
    };
    resize();
    const observer=new web.ResizeObserver(resize);
    observer.observe(el);
    return()=>observer.disconnect();
  },[capture]);
  useEffect(()=>{
    const el=area.current;
    const wheel=(event:any)=>{
      const next=wheelZoom(event,current.current.zoom,el.clientHeight);
      if(next===undefined||!event.cancelable)return;
      event.preventDefault();event.stopPropagation();
      const box=el.getBoundingClientRect();
      magnify(next,event.clientX-box.left,event.clientY-box.top);
    };
    let pinch:{distance:number;zoom:number}|undefined;
    const touch=(event:any)=>{
      if(event.touches.length!==2){pinch=undefined;return;}
      const [a,b]=event.touches,distance=Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);
      if(!pinch){if(distance>0)pinch={distance,zoom:current.current.zoom};return;}
      if(!event.cancelable)return;
      event.preventDefault();
      const box=el.getBoundingClientRect();
      magnify(clampZoom(pinch.zoom*distance/pinch.distance),(a.clientX+b.clientX)/2-box.left,(a.clientY+b.clientY)/2-box.top);
    };
    el.addEventListener('wheel',wheel,{passive:false});
    const touchEvents=['touchstart','touchmove','touchend','touchcancel'];
    for(const type of touchEvents)el.addEventListener(type,touch,{passive:false});
    return()=>{
      el.removeEventListener('wheel',wheel);
      for(const type of touchEvents)el.removeEventListener(type,touch);
    };
  },[magnify]);

  const go=(n:number,fraction=0)=>{
    if(!Number.isInteger(n)||n<1||n>doc.numPages||!area.current)return;
    const l=current.current;
    pending.current=null;
    area.current.scrollTop=l.top(n)+l.height(n)*fraction-gap;
    setJump({n,y:area.current.scrollTop});setContents(false);sync();
  };
  const button=(title:string,label:string,action:()=>void,disabled=false)=>
    <Pressable accessibilityRole="button" accessibilityLabel={title} {...{title}} disabled={disabled} onPress={action}
      style={{paddingHorizontal:9,minHeight:36,justifyContent:'center',opacity:disabled?.35:1}}>
      <Text style={{color:c.foreground,fontSize:13}}>{label}</Text>
    </Pressable>;
  const sheets=[];
  if(size.width){
    const first=layout.at(scroll.y-size.height*.6),last=layout.at(scroll.y+size.height*1.6);
    for(let n=first;n<=last;n++)sheets.push(<PdfSheet key={n} doc={doc} number={n} zh={zh} measure={measure}
      top={layout.top(n)} left={layout.left} width={layout.width} height={layout.height(n)}
      x={scroll.x} y={scroll.y} areaWidth={size.width} areaHeight={size.height}/>);
  }
  const shortcut=zh?'Ctrl + 滚轮缩放 PDF':'Ctrl + wheel to zoom PDF';
  const hint=zh?shortcut+'，点击恢复适宽':shortcut+'. Click to fit width';
  return <View testID="document-pdf" style={{flex:1,minHeight:0}}>
    <View style={{flexDirection:'row',flexWrap:'wrap',alignItems:'center',justifyContent:'center',borderBottomWidth:1,borderColor:c.border}}>
      {button(zh?'目录':'Contents',zh?'目录':'Contents',()=>setContents(v=>!v))}
      {button(zh?'上一页':'Previous page','‹',()=>go(number-1),number===1)}
      {createElement('input',{key:number,'aria-label':zh?'页码':'Page number',defaultValue:number,inputMode:'numeric',
        style:{fontSize:13,padding:4,width:42,textAlign:'center',border:'1px solid '+c.border,borderRadius:4,color:c.foreground,background:c.surface1},
        onFocus:(e:any)=>e.currentTarget.select(),
        onBlur:(e:any)=>{const el=e.currentTarget,n=Number(el.value);el.value=String(number);if(n!==number)go(n);},
        onKeyDown:(e:any)=>{if(e.key==='Escape')e.currentTarget.value=String(number);if(['Enter','Escape'].includes(e.key))e.currentTarget.blur();}})}
      <Text style={{fontSize:12,color:c.foregroundMuted}}> / {doc.numPages}</Text>
      {button(zh?'下一页':'Next page','›',()=>go(number+1),number===doc.numPages)}
      {button(zh?'缩小':'Zoom out','−',()=>magnify(clampZoom(zoom-.25)),zoom<=.25)}
      <Pressable accessibilityRole="button" accessibilityLabel={zh?'适应宽度':'Fit width'} {...{title:hint}} onPress={()=>magnify(1)}
        style={{minHeight:36,minWidth:48,justifyContent:'center',alignItems:'center'}}>
        <Text style={{fontSize:12,color:c.foreground}}>{Math.round(zoom*100)}%</Text>
      </Pressable>
      {button(zh?'放大':'Zoom in','+',()=>magnify(clampZoom(zoom+.25)),zoom>=8)}
      {size.width>570?<Text style={{color:c.foregroundMuted,fontSize:11,marginLeft:12}}>{shortcut}</Text>:null}
    </View>
    <View style={{flex:1,minHeight:0}}>
      {createElement('div',{ref:area,'data-testid':'pdf-scroll',tabIndex:0,onScroll:sync,
        style:{flex:'1 1 0%',minHeight:0,overflow:'auto',overflowAnchor:'none',touchAction:'pan-x pan-y',overscrollBehavior:'contain',background:c.surface1}},
        createElement('style',null,textStyles),
        createElement('div',{style:{position:'relative',width:layout.width+2*layout.left,height:layout.total}},...sheets))}
      {contents?<PdfContents doc={doc} colors={c} zh={zh} page={number} go={go} close={()=>setContents(false)}/>:null}
    </View>
  </View>;
}
