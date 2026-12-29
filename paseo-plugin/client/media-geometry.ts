export type MediaPoint={x:number;y:number};
export type MediaGeometry={width:number;height:number;contentWidth:number;contentHeight:number;upscale?:boolean};
export type MediaTransform={scale:number;x:number;y:number;automatic:boolean};
export function mediaFit(g:MediaGeometry){return Math.max(Number.EPSILON,Math.min(g.upscale?Infinity:1,Math.max(1,g.width-16)/Math.max(1,g.contentWidth),Math.max(1,g.height-16)/Math.max(1,g.contentHeight)));}
export function fittedMedia(g:MediaGeometry):MediaTransform{return{scale:mediaFit(g),x:0,y:0,automatic:true};}
export function constrainMedia(view:MediaTransform,g:MediaGeometry):MediaTransform{
  if(view.automatic)return fittedMedia(g);
  const scale=Math.max(Math.min(.01,mediaFit(g)),Math.min(Math.max(8,mediaFit(g)*8),Number.isFinite(view.scale)?view.scale:mediaFit(g)));
  const x=Math.max(0,(g.contentWidth*scale-Math.max(1,g.width-16))/2),y=Math.max(0,(g.contentHeight*scale-Math.max(1,g.height-16))/2);
  return{scale,x:Math.max(-x,Math.min(x,view.x)),y:Math.max(-y,Math.min(y,view.y)),automatic:false};
}
/** Keep the source pixel under the cursor/finger stationary, including a moving pinch centre. */
export function zoomMedia(view:MediaTransform,g:MediaGeometry,scale:number,from:MediaPoint,to=from):MediaTransform{
  const limited=constrainMedia({...view,scale,automatic:false},g).scale;
  return constrainMedia({scale:limited,x:to.x-g.width/2-(from.x-g.width/2-view.x)*limited/view.scale,y:to.y-g.height/2-(from.y-g.height/2-view.y)*limited/view.scale,automatic:false},g);
}
// Preserve the visible centre, even when coming back to a narrower panel.
export function mediaFocus(view:MediaTransform,g:MediaGeometry){
  if(view.automatic||!g.contentWidth||!g.contentHeight)return;
  return {scale:view.scale,u:view.x/(g.contentWidth*view.scale),v:view.y/(g.contentHeight*view.scale)};
}
export function restoreMedia(focus:NonNullable<ReturnType<typeof mediaFocus>>,g:MediaGeometry){
  return constrainMedia({scale:focus.scale,x:focus.u*g.contentWidth*focus.scale,
    y:focus.v*g.contentHeight*focus.scale,automatic:false},g);
}
export function adjustedMedia(view:MediaTransform,g:MediaGeometry){return Math.abs(view.scale-mediaFit(g))>.0001||Math.abs(view.x)>.1||Math.abs(view.y)>.1;}
