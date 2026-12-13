import {createElement,useEffect,useRef,useState} from 'react';
import {Platform,Pressable,Text,View} from 'react-native';
import {useRpc} from '@getpaseo/plugin/client';
import type {PDFDocumentProxy} from 'pdfjs-dist/build/pdf.min.mjs';
import {pdfAssetRpc} from '../shared/pdf-assets';
import {previewBytes} from '../shared/preview-registry';
import type {DocumentPage} from '../shared/document';
import {decodeMedia} from './document-media-platform';
import {mediaChunk} from './document-media-reader';
import {PdfBook} from './pdf-book';
import {openPdf} from './pdf-reader';
import {useWorkbenchLocale} from './i18n';

type Props={
  owner:string;workspaceId:string;instance:string;path:string;page:DocumentPage;
  call(request:Record<string,unknown>):Promise<any>;theme:any;onRetry():void;
};
type Password={update(value:string):void;incorrect:boolean};
const web=globalThis as any;
export function DocumentPdfView({owner,workspaceId,instance,path,page,call,theme,onRetry}:Props){
  const zh=useWorkbenchLocale()==='zh-CN',c=theme.colors,asset=useRpc(pdfAssetRpc),assetRef=useRef(asset);
  assetRef.current=asset;
  const [doc,setDoc]=useState<PDFDocumentProxy>(),[error,setError]=useState(''),[password,setPassword]=useState<Password>();
  const cancel=useRef<()=>void>(()=>{});
  const media=page.media!;
  useEffect(()=>{
    if(Platform.OS!=='web')return;
    const target={owner,workspaceId,instance,path,version:page.version,size:page.size,media};
    setDoc(undefined);setError('');setPassword(undefined);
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

  const button=(title:string,label:string,action:()=>void,disabled=false)=>
    <Pressable accessibilityRole="button" accessibilityLabel={title} disabled={disabled} onPress={action}
      style={{paddingHorizontal:9,minHeight:36,justifyContent:'center',opacity:disabled?.35:1}}>
      <Text style={{color:c.foreground,fontSize:13}}>{label}</Text>
    </Pressable>;
  const input={fontSize:14,padding:4,border:'1px solid '+c.border,borderRadius:4,color:c.foreground,background:c.surface1};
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
  return <PdfBook doc={doc} zh={zh} colors={c}/>;
}
