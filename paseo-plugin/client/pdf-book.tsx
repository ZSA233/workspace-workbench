import {createElement,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {View} from 'react-native';
import type {PDFDocumentProxy} from 'pdfjs-dist/build/pdf.min.mjs';
import {pdfLayout,clampZoom,wheelZoom,gap,type Layout} from './pdf-layout';
import {PdfSheet,textStyles} from './pdf-sheet';
import type {ReadingPosition} from './document-reader';
import {PdfToolbar} from './pdf-toolbar';
import {PdfContents} from './pdf-contents';

const web=globalThis as any;
type Props={position:ReadingPosition;doc:PDFDocumentProxy;zh:boolean;colors:any};
type Anchor=ReturnType<Layout['anchor']>&{x:number;y:number};

export function PdfBook({position,doc,zh,colors:c}:Props){
  const area=useRef<any>(null),pending=useRef<Anchor|null>(null);
  const [size,setSize]=useState({width:0,height:0}),[scroll,setScroll]=useState({x:0,y:0});
  const [resume,setResume]=useState(()=>position.pdf);
  const [zoom,setZoom]=useState(resume?.zoom??1),[contents,setContents]=useState(false);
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
    if(!el?.clientWidth||!el.clientHeight)return;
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
    if(!size.width||!el)return;
    pending.current=null;
    if(resume){
      // Restore a point on the page, not an absolute offset in an estimated
      // document. Do this before mounting sheets so a return skips page one.
      el.scrollLeft=layout.left+layout.width*resume.u-size.width/2;
      el.scrollTop=layout.top(resume.n)+layout.height(resume.n)*resume.v-gap;
      setResume(undefined);
      sync();
      if(resume.page)setJump({n:resume.page,y:el.scrollTop});
    }else if(point){
      el.scrollLeft=layout.left+layout.width*point.u-point.x;
      el.scrollTop=layout.top(point.n)+layout.height(point.n)*point.v-point.y;
      sync();
    }
  },[layout,sync,resume,size.width]);

  useLayoutEffect(()=>{
    if(!size.width||resume||!area.current?.clientWidth)return;
    position.pdf={...layout.anchor(scroll.x+size.width/2,scroll.y+gap),zoom,page:jump?.n};
  },[position,resume,layout,scroll,zoom,size.width,jump]);

  useLayoutEffect(()=>{
    const el=area.current;
    let width=0;
    const resize=()=>{
      const next=el.clientWidth;
      if(!next||!el.clientHeight)return;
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
  const sheets=[];
  if(size.width&&!resume){
    const first=layout.at(scroll.y-size.height*.6),last=layout.at(scroll.y+size.height*1.6);
    for(let n=first;n<=last;n++)sheets.push(<PdfSheet key={n} doc={doc} number={n} zh={zh} measure={measure}
      top={layout.top(n)} left={layout.left} width={layout.width} height={layout.height(n)}
      x={scroll.x} y={scroll.y} areaWidth={size.width} areaHeight={size.height}/>);
  }
  return <View testID="document-pdf" style={{flex:1,minHeight:0}}>
    <PdfToolbar zh={zh} colors={c} width={size.width} page={number} total={doc.numPages} zoom={zoom}
      contents={contents} toggle={()=>setContents(v=>!v)} go={go} magnify={magnify}/>
    <View style={{flex:1,minHeight:0}}>
      {createElement('div',{ref:area,'data-testid':'pdf-scroll',tabIndex:0,onScroll:sync,
        style:{flex:'1 1 0%',minHeight:0,overflow:'auto',overflowAnchor:'none',touchAction:'pan-x pan-y',overscrollBehavior:'contain',background:c.surface1}},
        createElement('style',null,textStyles),
        createElement('div',{style:{position:'relative',width:layout.width+2*layout.left,height:layout.total}},...sheets))}
      {contents?<PdfContents doc={doc} colors={c} zh={zh} page={number} go={go} close={()=>setContents(false)}/>:null}
    </View>
  </View>;
}
