import {createElement,useEffect,useRef,useState} from 'react';
import {Platform,Pressable,Text,View} from 'react-native';
import {useRpc} from '@getpaseo/plugin/client';
import type {PDFDocumentProxy,PDFPageProxy,RenderTask,TextLayer} from 'pdfjs-dist/build/pdf.min.mjs';
import {pdfAssetRpc} from '../shared/pdf-assets';
import {previewBytes} from '../shared/preview-registry';
import type {DocumentPage} from '../shared/document';
import {decodeMedia} from './document-media-platform';
import {mediaChunk} from './document-media-reader';
import {openPdf} from './pdf-reader';
import {useWorkbenchLocale} from './i18n';

type Props={
  owner:string;workspaceId:string;instance:string;path:string;page:DocumentPage;
  call(request:Record<string,unknown>):Promise<any>;theme:any;onRetry():void;
};
type Password={update(value:string):void;incorrect:boolean};
const web=globalThis as any;
const textStyles=`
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

export function DocumentPdfView({owner,workspaceId,instance,path,page,call,theme,onRetry}:Props){
  const zh=useWorkbenchLocale()==='zh-CN',c=theme.colors,asset=useRpc(pdfAssetRpc),assetRef=useRef(asset);
  assetRef.current=asset;
  const [doc,setDoc]=useState<PDFDocumentProxy>(),[error,setError]=useState(''),[password,setPassword]=useState<Password>();
  const [number,setNumber]=useState(1),[zoom,setZoom]=useState(1),[width,setWidth]=useState(0),[busy,setBusy]=useState(true);
  const canvas=useRef<any>(null),text=useRef<any>(null),scroller=useRef<any>(null),cancel=useRef<()=>void>(()=>{});
  const media=page.media!;
  useEffect(()=>{
    if(Platform.OS!=='web')return;
    const target={owner,workspaceId,instance,path,version:page.version,size:page.size,media};
    setDoc(undefined);setError('');setPassword(undefined);setBusy(true);
    const release=openPdf({
      size:page.size,read:n=>mediaChunk(target,call,n),asset:async input=>decodeMedia(await assetRef.current(input)),
      password:(update,incorrect)=>setPassword({update,incorrect}),
      ready:value=>{setPassword(undefined);setDoc(value);},
      error:reason=>{setPassword(undefined);setError((reason as any)?.code||'invalid');},
    });
    cancel.current=release;
    const restore=(event:any)=>{if(event.persisted)onRetry();};
    web.addEventListener?.('pageshow',restore);
    return()=>{web.removeEventListener?.('pageshow',restore);release();};
  },[owner,workspaceId,instance,path,page.version,page.size,media,call,onRetry]);

  useEffect(()=>{
    const area=scroller.current;
    if(!doc||!area||error)return;
    const resize=()=>setWidth(area.clientWidth);
    resize();
    const observer=new web.ResizeObserver(resize);
    observer.observe(area);
    return()=>observer.disconnect();
  },[doc,error]);

  useEffect(()=>{
    if(!doc||!width||error)return;
    let live=true,task:RenderTask|undefined,sheet:PDFPageProxy|undefined,layer:TextLayer|undefined;
    const node=canvas.current,container=text.current;
    setBusy(true);
    void (async()=>{
      const page=await doc.getPage(number);
      if(!live)return;
      sheet=page;
      const base=page.getViewport({scale:1});
      const scale=Math.max(1,width-24)/base.width*zoom;
      const view=page.getViewport({scale});
      // Clamp pixel allocation independently of CSS zoom on high-DPI phones.
      const density=Math.min(web.devicePixelRatio||1,2,8192/Math.max(view.width,view.height),Math.sqrt(12_000_000/(view.width*view.height)));
      if(!Number.isFinite(density)||density<=0)throw Error('Invalid page size');
      node.width=Math.max(1,Math.floor(view.width*density));
      node.height=Math.max(1,Math.floor(view.height*density));
      node.style.width=view.width+'px';node.style.height=view.height+'px';
      scroller.current.scrollTo(0,0);
      task=page.render({canvas:node,viewport:view,transform:[density,0,0,density,0,0]});
      await task.promise;
      if(!live)return;
      setBusy(false);
      // Text selection is optional. Scans or malformed font maps still display.
      try{
        const {TextLayer}=await import('pdfjs-dist/build/pdf.min.mjs');
        if(!live)return;
        container.style.setProperty('--total-scale-factor',String(scale*view.userUnit));
        layer=new TextLayer({container,viewport:view,textContentSource:page.streamTextContent()});
        await layer.render();
      }catch{if(live)container.replaceChildren();}
    })().catch(()=>{if(live){cancel.current();setError('invalid');}});
    return()=>{live=false;task?.cancel();layer?.cancel();container.replaceChildren();sheet?.cleanup();};
  },[doc,number,zoom,width,error]);

  const button=(title:string,label:string,action:()=>void,disabled=false)=>
    <Pressable accessibilityRole="button" accessibilityLabel={title} disabled={disabled} onPress={action}
      style={{paddingHorizontal:9,minHeight:36,justifyContent:'center',opacity:disabled?.35:1}}>
      <Text style={{color:c.foreground,fontSize:13}}>{label}</Text>
    </Pressable>;
  const input={fontSize:14,padding:4,border:'1px solid '+c.border,borderRadius:4,color:c.foreground,background:c.surface1};
  const submit=(el:any)=>{
    const n=Number(el.value);
    if(Number.isInteger(n)&&doc&&n>=1&&n<=doc.numPages)setNumber(n);
    else el.value=String(number);
  };
  if(Platform.OS!=='web')return <Text style={{padding:12,color:c.foregroundMuted}}>{zh?'请在浏览器中预览 PDF，或下载原文件。':'Use the Web UI or download the PDF.'}</Text>;
  if(error){
    const message=error==='media_preview_limit'?(zh?`PDF 超过 ${previewBytes.pdf/1024**2} MiB，请下载原文件。`:`PDF exceeds ${previewBytes.pdf/1024**2} MiB. Use Download.`):
      error==='cancelled'?(zh?'已取消预览。':'Preview cancelled.'):
      ['file_source_changed','workspace_instance_changed','media_response_invalid'].includes(error)?(zh?'文件已变化，请刷新。':'File changed. Refresh to retry.'):
      (zh?'无法显示此 PDF，请重试或下载原文件。':'Unable to display this PDF. Retry or download the file.');
    return <View testID="pdf-error" style={{padding:16,alignItems:'flex-start'}}>
      <Text style={{color:c.foregroundMuted}}>{message}</Text>
      {error!=='media_preview_limit'?button(zh?'重试':'Retry',zh?'重试':'Retry',onRetry):null}
    </View>;
  }
  if(!doc)return <View style={{flex:1,gap:10,justifyContent:'center',alignItems:'center'}}>
    {password?<>
      <Text style={{color:c.foreground}}>{password.incorrect?(zh?'密码错误，请重试。':'Incorrect password. Try again.'):(zh?'此 PDF 需要密码。':'This PDF requires a password.')}</Text>
      {createElement('form',{onSubmit:(e:any)=>{e.preventDefault();const field=e.currentTarget.elements.password;password.update(field.value);field.value='';setPassword(undefined);}},
        createElement('input',{type:'password',name:'password',autoComplete:'off',autoFocus:true,style:{...input,width:150},'aria-label':zh?'PDF 密码':'PDF password'}),
        createElement('button',{type:'submit',style:{...input,marginLeft:8}},zh?'打开':'Open'))}
    </>:<Text style={{color:c.foregroundMuted}}>{zh?'正在打开 PDF…':'Opening PDF…'}</Text>}
    {button(zh?'取消加载':'Cancel loading',zh?'取消':'Cancel',()=>{cancel.current();setError('cancelled');})}
  </View>;
  return <View testID="document-pdf" style={{flex:1,minHeight:0}}>
    <View style={{flexDirection:'row',flexWrap:'wrap',justifyContent:'center',alignItems:'center',borderBottomWidth:1,borderColor:c.border}}>
      {button(zh?'上一页':'Previous page','‹',()=>setNumber(n=>n-1),number===1)}
      {createElement('input',{key:number,'aria-label':zh?'页码':'Page number',defaultValue:number,inputMode:'numeric',style:{...input,width:44,textAlign:'center'},onBlur:(e:any)=>submit(e.currentTarget),onKeyDown:(e:any)=>{if(e.key==='Enter')e.currentTarget.blur();}})}
      <Text style={{fontSize:12,color:c.foregroundMuted}}> / {doc.numPages}</Text>
      {button(zh?'下一页':'Next page','›',()=>setNumber(n=>n+1),number===doc.numPages)}
      {button(zh?'缩小':'Zoom out','−',()=>setZoom(z=>Math.max(.25,z-.25)),zoom<=.25)}
      {button(zh?'适应宽度':'Fit width',zoom===1?(zh?'适宽':'Fit'):`${Math.round(zoom*100)}%`,()=>setZoom(1))}
      {button(zh?'放大':'Zoom in','+',()=>setZoom(z=>Math.min(4,z+.25)),zoom>=4)}
    </View>
    {createElement('div',{ref:scroller,style:{flex:'1 1 0%',overflow:'auto',minHeight:0,minWidth:0,padding:12,boxSizing:'border-box',background:theme.colors.surface1,overscrollBehavior:'contain'}},
      createElement('style',null,textStyles),
      createElement('div',{style:{position:'relative',width:'max-content',margin:'0 auto',visibility:busy?'hidden':'visible'}},
        createElement('canvas',{ref:canvas,'data-testid':'pdf-page','data-ready':!busy,'aria-label':zh?`第 ${number} 页`:`Page ${number}`,style:{display:'block',background:'#fff'}}),
        createElement('div',{ref:text,className:'wb-pdf-text','data-testid':'pdf-text'})))}
    {busy?<Text style={{position:'absolute',top:54,alignSelf:'center',color:c.foregroundMuted}}>{zh?'正在渲染…':'Rendering…'}</Text>:null}
  </View>;
}
