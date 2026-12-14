import {adjustedMedia,constrainMedia,fittedMedia,mediaFit,zoomMedia,type MediaGeometry,type MediaPoint,type MediaTransform} from './media-geometry.ts';
type Options={geometry():MediaGeometry;get():MediaTransform;change(view:MediaTransform):void;video?:boolean;fullscreen?():boolean;tap?():void;backdrop?():void};
type Contact=MediaPoint&{start:MediaPoint;kind:string;moved:boolean};
/** Scoped DOM listeners: prevent only media gestures, never browser gestures outside this view. */
export function connectMediaGestures(element:any,options:Options){
  const points=new Map<number,Contact>(),listeners:[string,(e:any)=>void,any][]=[];let swallow=false,lastTap:{at:number;point:MediaPoint}|undefined,skipDouble=0,safari:{scale:number;point:MediaPoint}|undefined;
  const listen=(name:string,fn:(e:any)=>void,config:any={passive:false})=>{element.addEventListener(name,fn,config);listeners.push([name,fn,config]);};
  const point=(e:any):MediaPoint=>{const box=element.getBoundingClientRect();return{x:e.clientX-box.left,y:e.clientY-box.top};};
  const centre=()=>{const g=options.geometry();return{x:g.width/2,y:g.height/2};};
  const ui=(e:any)=>!!e.target?.closest?.('[data-media-ui]');
  const ignored=(e:any)=>{const g=options.geometry(),p=point(e);return ui(e)||options.fullscreen?.()||!g.contentWidth||!g.contentHeight||options.video&&!adjustedMedia(options.get(),g)&&p.y>g.height-80;};
  const prevent=(e:any)=>{e.preventDefault?.();e.stopPropagation?.();};
  const capture=(id:number)=>{try{element.setPointerCapture?.(id);}catch{}};
  const release=(id:number)=>{try{if(element.hasPointerCapture?.(id))element.releasePointerCapture(id);}catch{}};
  const pair=()=>{const [a,b]=[...points.values()];return{point:{x:(a.x+b.x)/2,y:(a.y+b.y)/2},distance:Math.hypot(a.x-b.x,a.y-b.y)};};
  const toggle=(p:MediaPoint)=>{const g=options.geometry(),v=options.get();options.change(adjustedMedia(v,g)?fittedMedia(g):zoomMedia(v,g,Math.max(1,mediaFit(g)*2),p));};
  // Pointer capture retargets the final click to the surface. Hit-test the
  // actual rendered image at both ends, and ignore drags and pinches.
  const outside=(p:MediaPoint)=>{
    const g=options.geometry(),v=options.get();
    return Math.abs(p.x-g.width/2-v.x)>g.contentWidth*v.scale/2||
      Math.abs(p.y-g.height/2-v.y)>g.contentHeight*v.scale/2;
  };
  let backgroundClick=false;
  const down=(e:any)=>{
    if(e.button!==undefined&&e.button!==0||ignored(e))return;
    if(!points.size)swallow=false;const p=point(e);
    backgroundClick=!!options.backdrop&&!points.size&&outside(p);
    points.set(e.pointerId,{...p,start:p,kind:e.pointerType||'mouse',moved:false});
    if(!options.video||adjustedMedia(options.get(),options.geometry())||points.size>1){if(e.pointerType!=='touch')element.focus?.({preventScroll:true});capture(e.pointerId);prevent(e);}
    if(points.size>1){safari=undefined;for(const [id,p]of points){p.moved=true;capture(id);}}
  };
  const move=(e:any)=>{
    const previous=points.get(e.pointerId);if(!previous)return;
    const before=points.size>1?pair():undefined,p=point(e);points.set(e.pointerId,{...previous,...p});
    if(before){const after=pair();if(before.distance>1&&after.distance>1)options.change(zoomMedia(options.get(),options.geometry(),options.get().scale*after.distance/before.distance,before.point,after.point));for(const p of points.values())p.moved=true;prevent(e);}
    else if(Math.hypot(p.x-previous.start.x,p.y-previous.start.y)>4||previous.moved){
      points.get(e.pointerId)!.moved=true;
      if(adjustedMedia(options.get(),options.geometry())){const v=options.get();options.change(constrainMedia({...v,x:v.x+p.x-previous.x,y:v.y+p.y-previous.y,automatic:false},options.geometry()));capture(e.pointerId);prevent(e);}
    }
  };
  const finish=(e:any,cancel=false)=>{
    const p=points.get(e.pointerId);if(!p)return;points.delete(e.pointerId);release(e.pointerId);
    if(backgroundClick&&(cancel||p.moved||!outside(point(e))||Math.hypot(point(e).x-p.start.x,point(e).y-p.start.y)>4))backgroundClick=false;
    if(p.moved){swallow=true;lastTap=undefined;}
    else if(!cancel&&!backgroundClick&&!options.video&&p.kind==='touch'){
      const now=Date.now();if(lastTap&&now-lastTap.at<300&&Math.hypot(p.x-lastTap.point.x,p.y-lastTap.point.y)<24){toggle(p);prevent(e);lastTap=undefined;skipDouble=now+600;swallow=true;}else lastTap={at:now,point:p};
    }
    for(const p of points.values()){p.start={x:p.x,y:p.y};p.moved=true;}
  };
  const cancel=()=>{for(const id of [...points.keys()]){points.delete(id);release(id);}safari=undefined;lastTap=undefined;swallow=false;backgroundClick=false;};
  listen('wheel',e=>{if(ignored(e))return;const g=options.geometry(),v=options.get(),factor=e.deltaMode===1?16:e.deltaMode===2?g.height:1;
    if(e.shiftKey&&!e.ctrlKey){if(!adjustedMedia(v,g))return;options.change(constrainMedia({...v,x:v.x-(e.deltaX||e.deltaY)*factor,automatic:false},g));prevent(e);return;}
    const delta=e.deltaY*factor;if(!Number.isFinite(delta)||delta===0)return;prevent(e);if(safari)return;
    options.change(zoomMedia(v,g,v.scale*Math.exp(Math.max(-1.5,Math.min(1.5,-delta*(e.ctrlKey?.008:.002)))),point(e)));
  });
  // Pointer Events cover mouse, touch and pen. Only old clients use the Touch fallback.
  if(typeof(element.ownerDocument?.defaultView?.PointerEvent||(globalThis as any).PointerEvent)==='function'||!element.ownerDocument){
    listen('pointerdown',down);listen('pointermove',move);listen('pointerup',e=>finish(e));listen('pointercancel',e=>finish(e,true));listen('lostpointercapture',e=>finish(e,true));listen('pointerleave',e=>{if(!element.hasPointerCapture?.(e.pointerId)&&e.pointerType==='mouse')finish(e,true);});
  }else{
    const touch=(e:any,t:any)=>({pointerId:t.identifier,pointerType:'touch',clientX:t.clientX,clientY:t.clientY,target:e.target,preventDefault:()=>e.preventDefault(),stopPropagation:()=>e.stopPropagation()});
    listen('touchstart',e=>{for(const t of e.changedTouches)down(touch(e,t));});listen('touchmove',e=>{for(const t of e.changedTouches)move(touch(e,t));});listen('touchend',e=>{for(const t of e.changedTouches)finish(touch(e,t));});listen('touchcancel',e=>{for(const t of e.changedTouches)finish(touch(e,t),true);});
  }
  listen('click',e=>{if(ui(e))return;if(swallow&&e.detail!==0){swallow=false;prevent(e);e.stopImmediatePropagation?.();return;}
    if(backgroundClick&&options.backdrop&&e.detail!==0){
      backgroundClick=false;prevent(e);options.backdrop();return;
    }
    if(options.video&&adjustedMedia(options.get(),options.geometry()))options.tap?.();},true);
  listen('dblclick',e=>{if(!options.video&&!ignored(e)){prevent(e);if(Date.now()>=skipDouble)toggle(point(e));}});
  listen('gesturestart',e=>{if(ignored(e))return;prevent(e);if(points.size<2)safari={scale:options.get().scale,point:Number.isFinite(e.clientX)?point(e):centre()};});
  listen('gesturechange',e=>{if(ui(e)||options.fullscreen?.())return;prevent(e);if(safari&&points.size<2&&Number.isFinite(e.scale)&&e.scale>0)options.change(zoomMedia(options.get(),options.geometry(),safari.scale*e.scale,safari.point));});
  listen('gestureend',()=>{safari=undefined;});
  listen('keydown',e=>{if(ui(e)||e.ctrlKey||e.metaKey||options.fullscreen?.())return;const v=options.get(),g=options.geometry();
    if(e.key==='+'||e.key==='='){options.change(zoomMedia(v,g,v.scale*1.5,centre()));prevent(e);}else if(e.key==='-'){options.change(zoomMedia(v,g,v.scale/1.5,centre()));prevent(e);}else if(e.key==='0'){options.change(fittedMedia(g));prevent(e);}else if(!options.video&&adjustedMedia(v,g)&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){options.change(constrainMedia({...v,x:v.x+(e.key==='ArrowLeft'?32:e.key==='ArrowRight'?-32:0),y:v.y+(e.key==='ArrowUp'?32:e.key==='ArrowDown'?-32:0),automatic:false},g));prevent(e);}
  });
  listen('focusout',e=>{if(!e.relatedTarget||!element.contains?.(e.relatedTarget))cancel();});
  return{cancel,dispose:()=>{cancel();for(const[name,fn,config]of listeners)element.removeEventListener(name,fn,config);}};
}
