import test from 'node:test';
import assert from 'node:assert/strict';
import {adjustedMedia,constrainMedia,fittedMedia,zoomMedia,type MediaGeometry} from '../client/media-geometry.ts';
import {connectMediaGestures} from '../client/media-gestures.ts';
const geometry:MediaGeometry={width:500,height:400,contentWidth:1000,contentHeight:800};
const close=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);
function harness(video=false,backdrop?:()=>void){
 const listeners=new Map<string,{fn:(e:any)=>void;config:any}>(),captured=new Set<number>();let view=fittedMedia(geometry),changes=0,taps=0,full=false;
 const element={addEventListener:(name:string,fn:any,config:any)=>listeners.set(name,{fn,config}),removeEventListener:(name:string)=>listeners.delete(name),getBoundingClientRect:()=>({left:10,top:20}),setPointerCapture:(id:number)=>captured.add(id),hasPointerCapture:(id:number)=>captured.has(id),releasePointerCapture:(id:number)=>captured.delete(id),focus(){},contains:(target:any)=>target===element};
 const controls=connectMediaGestures(element,{video,backdrop,geometry:()=>geometry,get:()=>view,change:next=>{view=next;changes++;},tap:()=>taps++,fullscreen:()=>full});
 const emit=(name:string,data:Record<string,any>={})=>{const event={clientX:260,clientY:220,button:0,pointerId:1,pointerType:'mouse',detail:1,deltaY:0,deltaMode:0,target:{closest:()=>null},prevented:false,preventDefault(){this.prevented=true;},stopPropagation(){},stopImmediatePropagation(){},...data};listeners.get(name)?.fn(event);return event;};
 return{element,controls,listeners,captured,emit,get:()=>view,count:()=>changes,taps:()=>taps,fullscreen:(value:boolean)=>full=value};
}
test('zoom preserves the source pixel under a moving cursor or pinch centre until an edge must clamp',()=>{
 const initial=fittedMedia(geometry),from={x:210,y:190},to={x:230,y:205};
 const next=zoomMedia(initial,geometry,initial.scale*3,from,to);
 close((from.x-geometry.width/2-initial.x)/initial.scale,(to.x-geometry.width/2-next.x)/next.scale);
 close((from.y-geometry.height/2-initial.y)/initial.scale,(to.y-geometry.height/2-next.y)/next.scale);
 const edge=constrainMedia({...next,x:1e9,y:-1e9},geometry);
 close((geometry.width-geometry.contentWidth*edge.scale)/2+edge.x,8);
 close((geometry.height-geometry.contentHeight*edge.scale)/2+edge.y+geometry.contentHeight*edge.scale,geometry.height-8);
 assert.equal(fittedMedia({...geometry,contentWidth:20,contentHeight:20}).scale,1);
 assert.ok(fittedMedia({...geometry,contentWidth:20,contentHeight:20,upscale:true}).scale>1);
 assert.ok(Number.isFinite(zoomMedia(initial,geometry,Infinity,from).scale));
});
test('wheel zoom is non-passive and scoped; controls, empty deltas and fullscreen keep their defaults',()=>{
 const h=harness();assert.equal(h.listeners.get('wheel')?.config.passive,false);
 const base=h.get().scale;assert.equal(h.emit('wheel',{deltaY:-200}).prevented,true);assert.ok(h.get().scale>base);
 const count=h.count();assert.equal(h.emit('wheel',{deltaY:-300,target:{closest:()=>true}}).prevented,false);assert.equal(h.emit('wheel',{deltaY:0}).prevented,false);assert.equal(h.count(),count);
 h.fullscreen(true);assert.equal(h.emit('wheel',{deltaY:-300}).prevented,false);assert.equal(h.count(),count);h.controls.dispose();
});
test('a pinch can become a one-finger pan without jumping, and cancellation releases every contact',()=>{
 const h=harness(),initial=h.get().scale;
 h.emit('pointerdown',{pointerId:1,pointerType:'touch',clientX:190});h.emit('pointerdown',{pointerId:2,pointerType:'touch',clientX:310});
 h.emit('pointermove',{pointerId:1,pointerType:'touch',clientX:130});h.emit('pointermove',{pointerId:2,pointerType:'touch',clientX:370});close(h.get().scale,initial*2);
 h.emit('pointerup',{pointerId:1,pointerType:'touch',clientX:130});const before=h.get().x;h.emit('pointermove',{pointerId:2,pointerType:'touch',clientX:390});close(h.get().x,before+20);
 h.emit('pointercancel',{pointerId:2,pointerType:'touch'});assert.equal(h.captured.size,0);
 h.emit('pointerdown',{pointerId:3});h.emit('lostpointercapture',{pointerId:3});h.controls.cancel();assert.equal(h.captured.size,0);
 const count=h.count();h.controls.dispose();h.emit('wheel',{deltaY:-100});assert.equal(h.count(),count);assert.equal(h.listeners.size,0);
});
test('panning suppresses its release click but leaves the next deliberate click and player buttons available',()=>{
 const h=harness(true);h.emit('wheel',{deltaY:-400});h.emit('pointerdown');h.emit('pointermove',{clientX:290});h.emit('pointerup',{clientX:290});
 assert.equal(h.emit('click').prevented,true);assert.equal(h.taps(),0);
 h.emit('pointerdown');h.emit('pointerup');h.emit('click');assert.equal(h.taps(),1);
 h.emit('click',{target:{closest:()=>true}});assert.equal(h.taps(),1);h.controls.dispose();
});
test('the native player bar is not a zoom surface and fitting restores its ordinary behaviour',()=>{
 const h=harness(true);assert.equal(h.emit('wheel',{clientY:390,deltaY:-400}).prevented,false);assert.equal(h.count(),0);
 h.emit('wheel',{deltaY:-400});assert.ok(adjustedMedia(h.get(),geometry));h.emit('keydown',{key:'0'});assert.equal(adjustedMedia(h.get(),geometry),false);
 assert.equal(h.emit('pointerdown',{clientY:390}).prevented,false);h.controls.dispose();
});
test('Safari gesture scale is absolute to gesture start and does not also apply a simultaneous wheel',()=>{
 const h=harness(),base=h.get().scale;h.emit('gesturestart');h.emit('gesturechange',{scale:1.5});close(h.get().scale,base*1.5);
 const count=h.count();h.emit('wheel',{ctrlKey:true,deltaY:-100});assert.equal(h.count(),count);
 h.emit('gesturechange',{scale:2});close(h.get().scale,base*2);h.emit('gestureend');h.emit('wheel',{ctrlKey:true,deltaY:-20});assert.ok(h.get().scale>base*2);h.controls.dispose();
});
test('a touch double tap toggles once even when the browser also synthesizes dblclick',()=>{
 const h=harness();for(let i=0;i<2;i++){h.emit('pointerdown',{pointerType:'touch'});h.emit('pointerup',{pointerType:'touch'});}assert.ok(adjustedMedia(h.get(),geometry));const count=h.count();h.emit('dblclick');assert.equal(h.count(),count);h.controls.dispose();
});
test('an attempted pan while fitted does not disable fitting when the viewport later narrows',()=>{
 const h=harness();h.emit('wheel',{shiftKey:true,deltaY:50});h.emit('keydown',{key:'ArrowLeft'});const resized={...geometry,width:300};close(constrainMedia(h.get(),resized).scale,fittedMedia(resized).scale);h.controls.dispose();
});

test('moving focus from a floating control into the picture keeps a drag active; leaving cancels it',()=>{
 const h=harness();h.emit('wheel',{deltaY:-400});h.emit('pointerdown');h.emit('focusout',{relatedTarget:h.element});const x=h.get().x;h.emit('pointermove',{clientX:290});assert.ok(h.get().x>x+20);h.emit('focusout',{relatedTarget:null});assert.equal(h.captured.size,0);const changes=h.count();h.emit('pointermove',{clientX:320});assert.equal(h.count(),changes);h.controls.dispose();
});

test('only an intentional background click dismisses the image overlay',()=>{
 let closed=0;
 const h=harness(false,()=>closed++),outside={clientX:12,clientY:22};
 const click=(a:object,b:object=a)=>{h.emit('pointerdown',a);h.emit('pointerup',b);h.emit('click',b);};
 click({});click({},outside);click(outside,{});
 h.emit('pointerdown',outside);h.emit('pointermove',{clientX:100});h.emit('pointerup',outside);h.emit('click',outside);
 h.emit('pointerdown',outside);h.emit('pointercancel',outside);h.emit('click',outside);
 h.emit('pointerdown',outside);h.emit('pointerdown',{...outside,pointerId:2});h.emit('pointerup',{...outside,pointerId:2});h.emit('pointerup',outside);h.emit('click',outside);
 assert.equal(closed,0);
 click(outside);assert.equal(closed,1);
 click({...outside,pointerType:'touch'});assert.equal(closed,2);
 h.controls.dispose();
});
