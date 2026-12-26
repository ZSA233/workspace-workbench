import {posix} from 'node:path';
import {documentLink} from '../../shared/document.ts';
import {imageTypes} from '../../shared/preview-registry.ts';
import {WorkbenchError} from './storage.ts';

// A runtime image may live alongside the document, beneath it, or in a
// sibling assets folder. Never let the document supply a filesystem root.
export function previewImageTarget(page:string,url:string){
  const denied=()=>new WorkbenchError('html_image_unavailable','Image unavailable in HTML preview');
  if(!url||url.length>2048||url!==url.trim()||/[\x00-\x1f\\]/.test(url))throw denied();
  const raw=url.split(/[?#]/,1)[0];
  let decoded:string;
  try{decoded=decodeURIComponent(raw);}catch{throw denied();}
  const parts=decoded.split('/').filter(p=>p!=='.');
  if(parts[0]==='..')parts.shift();
  if(!parts.length||parts.some(p=>!p||p.startsWith('.')||/[\x00-\x1f\x7f\\:%]/.test(p)))throw denied();
  const target=documentLink(page,raw);
  if(!target)throw denied();
  const extension=posix.extname(target.path).slice(1).toLowerCase();
  if(!['png','jpg','jpeg','gif','webp','avif','bmp'].includes(extension))throw denied();
  return {path:target.path,mime:imageTypes[extension as keyof typeof imageTypes]};
}

// Runs first in the sandbox. A single transferred port accepts image bytes
// only. No host URL, file handle, snapshot ID or RPC object enters the frame.
export function imageLoaderScript(channel:string){
  if(!/^[a-z0-9-]+$/i.test(channel))throw Error('Invalid preview image channel');
  return String.raw`(()=>{
    const channel=new MessageChannel(),port=channel.port1;
    const pending=new Map(),current=new WeakMap();
    const proto=HTMLImageElement.prototype,src=Object.getOwnPropertyDescriptor(proto,'src');
    const nativeSet=proto.setAttribute,nativeRemove=proto.removeAttribute;
    let serial=0;
    const finish=(id,data)=>{
      const job=pending.get(id);
      if(!job)return;
      pending.delete(id);clearTimeout(job.timer);
      const img=job.img;
      if(current.get(img)!==id||img.hasAttribute('src'))return;
      current.delete(img);
      if(data)src.set.call(img,data);
      else img.dispatchEvent(new Event('error'));
    };
    port.onmessage=e=>finish(e.data.id,e.data.data);
    const load=(img,url)=>{
      const old=current.get(img);
      if(old){clearTimeout(pending.get(old)?.timer);pending.delete(old);current.delete(img)}
      if(typeof url!=='string'||url.length>2048||/^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(url)||
        !/\.(?:png|jpe?g|gif|webp|avif|bmp)(?:[?#]|$)/i.test(url))return false;
      nativeRemove.call(img,'src');
      if(pending.size>=64){queueMicrotask(()=>img.dispatchEvent(new Event('error')));return true}
      const id=++serial;
      current.set(img,id);
      pending.set(id,{img,timer:setTimeout(()=>finish(id),30000)});
      port.postMessage({id,url});
      return true;
    };
    Object.defineProperty(proto,'src',{...src,set(value){if(!load(this,value))src.set.call(this,value)}});
    proto.setAttribute=function(name,value){
      if(String(name).toLowerCase()!=='src'||!load(this,value))return nativeSet.call(this,name,value);
    };
    proto.removeAttribute=function(name){
      if(String(name).toLowerCase()==='src')load(this,null);
      return nativeRemove.call(this,name);
    };
    // Markup inserted by innerHTML bypasses JavaScript attribute setters.
    document.addEventListener('error',event=>{
      const img=event.target;
      if(img instanceof HTMLImageElement&&img.hasAttribute('src')&&load(img,img.getAttribute('src')))event.stopImmediatePropagation();
    },true);
    parent.postMessage({type:'workbench-preview-images',channel:'${channel}'},'*',[channel.port2]);
    document.currentScript.remove();
  })();`;
}
