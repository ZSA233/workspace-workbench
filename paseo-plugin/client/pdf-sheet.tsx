import {createElement,useEffect,useRef,useState} from 'react';
import type {PDFDocumentProxy,PDFPageProxy,RenderTask,TextLayer} from 'pdfjs-dist/build/pdf.min.mjs';

export const textStyles=`
  .wb-pdf-text{position:absolute;left:0;top:0;overflow:hidden;line-height:1;transform-origin:0 0;text-align:left;
    --scale-round-x:1px;--scale-round-y:1px;text-size-adjust:none;-webkit-text-size-adjust:none}
  .wb-pdf-text :is(span,br){position:absolute;white-space:pre;color:transparent;cursor:text;
    user-select:text;-webkit-user-select:text;transform-origin:0 0;
    font-size:calc(var(--font-height) * var(--total-scale-factor) * var(--min-font-size));
    transform:rotate(var(--rotate,0deg)) scaleX(var(--scale-x,1)) scale(calc(1 / var(--min-font-size)))}
  .wb-pdf-text span::selection{background:rgba(30,120,240,.32);color:transparent}
  .wb-pdf-text[data-main-rotation="90"]{transform:rotate(90deg) translateY(-100%)}
  .wb-pdf-text[data-main-rotation="180"]{transform:rotate(180deg) translate(-100%,-100%)}
  .wb-pdf-text[data-main-rotation="270"]{transform:rotate(270deg) translateX(-100%)}
`;

type Props={
  doc:PDFDocumentProxy;number:number;zh:boolean;top:number;left:number;width:number;height:number;
  x:number;y:number;areaWidth:number;areaHeight:number;measure(n:number,ratio:number):void;
};

// At high magnification render only a padded window of the page. A whole-page
// bitmap at 800% would either hit canvas limits or blur the very detail being read.
function windowStart(position:number,size:number,viewport:number){
  return Math.max(0,Math.min(Math.floor(position/384)*384-384,size-viewport-1152));
}
export function PdfSheet({doc,number,zh,top,left,width,height,x,y,areaWidth,areaHeight,measure}:Props){
  const bitmap=useRef<any>(null),text=useRef<any>(null);
  const [page,setPage]=useState<PDFPageProxy>(),[ready,setReady]=useState(false),[failed,setFailed]=useState(false);
  const sx=windowStart(x-left,width,areaWidth),sy=windowStart(y-top,height,areaHeight);
  const w=Math.min(width-sx,areaWidth+1152),h=Math.min(height-sy,areaHeight+1152);
  useEffect(()=>{
    let live=true,sheet:PDFPageProxy|undefined;
    void doc.getPage(number).then(value=>{
      if(!live)return;
      sheet=value;
      const base=value.getViewport({scale:1}),ratio=base.height/base.width;
      if(!Number.isFinite(ratio)||ratio<=0)throw Error('Invalid page size');
      measure(number,ratio);setPage(value);
    }).catch(()=>{if(live)setFailed(true);});
    return()=>{live=false;sheet?.cleanup();};
  },[doc,number,measure]);

  useEffect(()=>{
    if(!page)return;
    const target=bitmap.current;
    let live=true,task:RenderTask|undefined;
    // Keep the previous raster scaled during a wheel burst, then replace it
    // atomically with the new, full-resolution crop.
    const timer=setTimeout(()=>{
      void (async()=>{
        const view=page.getViewport({scale:width/page.getViewport({scale:1}).width});
        const canvas=target.ownerDocument.createElement('canvas');
        const density=Math.min((globalThis as any).devicePixelRatio||1,2,8192/Math.max(w,h),Math.sqrt(8_000_000/(w*h)));
        canvas.width=Math.ceil(w*density);canvas.height=Math.ceil(h*density);
        Object.assign(canvas.style,{position:'absolute',left:100*sx/width+'%',top:100*sy/view.height+'%',width:100*w/width+'%',height:100*h/view.height+'%'});
        task=page.render({canvas,viewport:view,transform:[density,0,0,density,-sx*density,-sy*density]});
        await task.promise;
        if(live){target.replaceChildren(canvas);setReady(true);setFailed(false);}
      })().catch(()=>{if(live)setFailed(true);});
    },target.firstChild?80:0);
    return()=>{live=false;clearTimeout(timer);task?.cancel();};
  },[page,width,sx,sy,w,h]);

  useEffect(()=>{
    if(!page||!ready)return;
    let live=true,layer:TextLayer|undefined;
    const container=text.current;
    const timer=setTimeout(()=>{
      void import('pdfjs-dist/build/pdf.min.mjs').then(async({TextLayer})=>{
        if(!live)return;
        const scale=width/page.getViewport({scale:1}).width;
        const viewport=page.getViewport({scale});
        container.style.setProperty('--total-scale-factor',String(scale*viewport.userUnit));
        layer=new TextLayer({container,viewport,textContentSource:page.streamTextContent()});
        await layer.render();
      }).catch(()=>{if(live)container.replaceChildren();});
    },100);
    return()=>{live=false;clearTimeout(timer);layer?.cancel();container.replaceChildren();};
  },[page,ready,width]);

  return createElement('div',{'data-testid':'pdf-page','data-page':number,'data-ready':ready&&!failed,
    'aria-label':zh?`第 ${number} 页`:`Page ${number}`,style:{position:'absolute',top,left,width,height,overflow:'hidden',background:'#fff',boxShadow:'0 1px 4px #0003'}},
    createElement('div',{ref:bitmap}),
    createElement('div',{ref:text,className:'wb-pdf-text','data-testid':'pdf-text'}),
    failed||!ready?createElement('div',{style:{padding:16,color:'#555',fontSize:13,textAlign:'center'}},failed?(zh?'本页无法显示':'Unable to display page'):'…'):null);
}
