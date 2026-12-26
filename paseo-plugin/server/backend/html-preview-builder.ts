import {randomUUID} from 'node:crypto';
import {imageTypes,videoTypes} from '../../shared/preview-registry.ts';
import { parse, serialize, defaultTreeAdapter as tree, type DefaultTreeAdapterMap } from 'parse5';
import postcss from 'postcss';
import values from 'postcss-value-parser';
import parseSrcset from 'parse-srcset';
import { posix } from 'node:path';
import { HTML_SOURCE_BYTES, HTML_RESOURCE_BYTES, HTML_SNAPSHOT_BYTES, HTML_MAX_DEPTH, HTML_MAX_RESOURCES, HTML_MAX_LINKS, isHtmlSibling, htmlSourceText } from '../../shared/html-preview.ts';
import { checkHtmlSize } from './html-preview-limits.ts';
import { WorkbenchError } from './storage.ts';
import type {DocumentAsset} from '../../shared/document.ts';
import {imageLoaderScript} from './html-preview-images.ts';
type Node=DefaultTreeAdapterMap['node'];
type Element=DefaultTreeAdapterMap['element'];
export type HtmlFiles={key:string;read(path:string,limit:number):Promise<{bytes:Buffer;version:string}>;stat(path:string):Promise<string>;image?(path:string,offset:number,version?:string):Promise<DocumentAsset>};
export const HTML_POLICY="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const mime=new Map(Object.entries({css:'text/css',js:'text/javascript',cjs:'text/javascript',...imageTypes,...videoTypes,woff:'font/woff',woff2:'font/woff2',ttf:'font/ttf',otf:'font/otf'}));
const dataUrl=(data:Buffer,type:string)=>`data:${type};base64,${data.toString('base64')}`;
export function htmlText(bytes:Buffer):string {
  const name=bytes[0]===255&&bytes[1]===254?'utf-16le':bytes[0]===254&&bytes[1]===255?'utf-16be':'utf-8';
  if(name==='utf-8'&&bytes.subarray(0,4096).includes(0))throw new WorkbenchError('html_binary','This file is not an HTML text document');
  return htmlSourceText(bytes);
}
const get=(node:Element,name:string)=>node.attrs.find(a=>a.name===name)?.value;
const set=(node:Element,name:string,value:string)=>{const a=node.attrs.find(a=>a.name===name);if(a)a.value=value;else node.attrs.push({name,value});};
const remove=(node:Element,name:string)=>{node.attrs=node.attrs.filter(a=>a.name!==name);};
const text=(node:Element)=>node.childNodes.filter(tree.isTextNode).map(n=>n.value).join('');
// CSS escapes must be resolved before path authorization (including escaped schemes).
function unescapeCss(value:string){return value.replace(/\\(?:([\da-f]{1,6})\s?|([^\r\n\f]))/gi,(_,hex:string,char:string)=>hex?String.fromCodePoint(Math.min(parseInt(hex,16)||0xfffd,0x10ffff)):char);}
function localPath(base:string,url:string):{path:string;fragment:string}|null {
  if(!url||url.startsWith('#'))return null;
  const raw=url.split('#')[0].split('?')[0];let decoded:string;
  try{decoded=decodeURIComponent(raw);}catch{throw Error('invalid URL encoding');}
  if(/[\u0000-\u0020\u007f\\]/.test(decoded.replaceAll(' ',''))||/^[a-z][a-z\d+.-]*:/i.test(decoded)||decoded.startsWith('//'))throw Error('external or invalid URL');
  const parts=decoded.startsWith('/')?[]:base.split('/').slice(0,-1);
  for(const part of decoded.split('/')){if(!part||part==='.')continue;if(part==='..'){if(!parts.length)throw Error('path outside workspace');parts.pop();}else parts.push(part);}
  if(!parts.length)throw Error('empty path');
  return {path:parts.join('/'),fragment:url.includes('#')?'#'+url.split('#').slice(1).join('#'):''};
}
/** parse5 builds attribute values character by character. Keep large Base64
 * payloads out of the tokenizer. Only the alphabet of a Base64 payload is
 * restored, so this cannot introduce markup or change quoting. */
function compactInlineMedia(source:string){
  const id=randomUUID().replaceAll('-',''),payloads:string[]=[];
  const compact=source.replace(/(data:(?:image|video)\/[a-z0-9.+-]+;base64,)([a-z0-9+/]+=*)/gi,
    (all,prefix,data)=>{
      if(data.length<65536)return all;
      payloads.push(data);
      return prefix+id+payloads.length+'Z';
    });
  return {compact,restore(output:string){
    if(!payloads.length)return output;
    return output.replace(new RegExp(id+'(\\d+)Z','g'),(all,index)=>payloads[Number(index)-1]??all);
  }};
}

/** Pure packaging engine; both source adapters authorize every file independently. */
export async function buildHtml(files:HtmlFiles,path:string,signal:AbortSignal,imageChannel?:string){
  const versions=new Map<string,string|null>(),warnings=new Set<string>(),cache=new Map<string,string>();let inputBytes=0,outputBytes=0;
  const links=new Set<string>();
  // Page links are not dependencies. Only offer a separate, explicit host
  // action for a sibling HTML file. Do not read it or forward query strings.
  function rememberLink(href:string){
    if(links.size>=HTML_MAX_LINKS)return;
    const raw=href.trim().split(/[?#]/,1)[0].replace(/^\.\//,'');
    if(raw.length>1024)return;
    let name:string;
    try{name=decodeURIComponent(raw);}catch{return;}
    if(isHtmlSibling(name)&&name!==posix.basename(path))links.add(name);
  }
  const check=()=>{if(signal.aborted)throw new WorkbenchError('html_cancelled','HTML preview cancelled');};
  const warn=(message:string)=>{if(warnings.size<100)warnings.add(message.slice(0,400));};
  const budget=(n:number)=>{outputBytes+=n;checkHtmlSize('snapshot',outputBytes,HTML_SNAPSHOT_BYTES);};
  async function read(name:string,limit:number){check();if(!versions.has(name)&&versions.size>=HTML_MAX_RESOURCES+1)throw new WorkbenchError('html_preview_limit','HTML preview has more than 128 dependencies');
    try{const result=await files.read(name,limit);if(!versions.has(name)){inputBytes+=result.bytes.length;checkHtmlSize('input',inputBytes,HTML_SNAPSHOT_BYTES);}versions.set(name,result.version);check();return result;}
    catch(error){if((error as any).code==='ENOENT')versions.set(name,null);throw error;}
  }
  async function resource(base:string,raw:string,kind:'asset'|'css'|'script',chain:string[]):Promise<string>{
    check();const url=raw.trim();if(!url||url.startsWith('#'))return url;
    if(/^data:/i.test(url))return url;
    let target:{path:string;fragment:string}|null;
    try{target=localPath(base,url);}catch{warn(`Blocked resource: ${url}`);return '';}
    if(!target)return '';
    const name=target.path,key=kind+':'+name;
    if(chain.includes(key)){warn(`Circular CSS import: ${name}`);return '';}
    if(chain.length>=HTML_MAX_DEPTH){warn(`Dependency depth exceeded: ${name}`);return '';}
    const cached=cache.get(key);
    if(cached!==undefined){budget(cached.length);return cached+target.fragment;}
    try{
      const value=await read(name,HTML_RESOURCE_BYTES);
      let bytes=value.bytes;
      if(kind==='css')bytes=Buffer.from(await css(htmlText(bytes),name,[...chain,key]));
      const type=kind==='css'?'text/css;charset=utf-8':kind==='script'?'text/javascript;charset=utf-8':mime.get(posix.extname(name).slice(1).toLowerCase());
      if(!type){warn(`Unsupported resource: ${name}`);return '';}
      if(kind==='script')bytes=Buffer.from(htmlText(bytes));
      const encoded=dataUrl(bytes,type);budget(encoded.length);cache.set(key,encoded);return encoded+target.fragment;
    }catch(error){if(['html_preview_limit','html_cancelled','file_source_changed','workspace_instance_changed'].includes((error as any).code))throw error;warn(`Unavailable resource: ${name}`);return '';}
  }
  async function cssValue(value:string,base:string,chain:string[]){
    const parsed=values(value),urls:values.FunctionNode[]=[];
    parsed.walk(node=>{if(node.type==='function'&&unescapeCss(node.value).toLowerCase()==='url'){urls.push(node);return false;}});
    for(const node of urls){const raw=node.nodes.length===1&&node.nodes[0].type==='string'?node.nodes[0].value:values.stringify(node.nodes);const uri=await resource(base,unescapeCss(raw),'asset',chain);node.value='url';node.nodes=[{type:'string',quote:'"',value:uri,sourceIndex:0,sourceEndIndex:0}];}
    return parsed.toString();
  }
  async function css(source:string,base:string,chain:string[]){
    const root=postcss.parse(source,{from:base}),tasks:(()=>Promise<void>)[]=[];
    root.walkAtRules(rule=>{if(rule.name.toLowerCase()==='charset'){rule.remove();return;}if(rule.name.toLowerCase()!=='import')return;
      tasks.push(async()=>{const params=values(rule.params),first=params.nodes.find(n=>n.type!=='space'&&n.type!=='comment');let raw:string|undefined;
        if(first?.type==='string')raw=first.value;else if(first?.type==='function'&&unescapeCss(first.value).toLowerCase()==='url')raw=first.nodes.length===1&&first.nodes[0].type==='string'?first.nodes[0].value:values.stringify(first.nodes);
        if(raw===undefined){warn(`Unsupported CSS import: ${base}`);rule.remove();return;}
        const uri=await resource(base,unescapeCss(raw),'css',chain);if(!uri){rule.remove();return;}
        const at=params.nodes.indexOf(first!);params.nodes.splice(at,1,{type:'string',quote:'"',value:uri,sourceIndex:0,sourceEndIndex:0});rule.params=params.toString();
      });
    });
    root.walkDecls(decl=>{tasks.push(async()=>{decl.value=await cssValue(decl.value,base,chain);});});
    for(const task of tasks){check();await task();}
    const result=root.toString();checkHtmlSize('css',Buffer.byteLength(result),HTML_SNAPSHOT_BYTES);return result;
  }
  const main=await read(path,HTML_SOURCE_BYTES),inline=compactInlineMedia(htmlText(main.bytes)),document=parse(inline.compact);
  async function visit(node:Node){check();if(tree.isElementNode(node)){
    const tag=node.tagName;
    if(tag==='meta'){
      const directive=get(node,'http-equiv')?.trim().toLowerCase();
      if(directive==='refresh'){warn('Omitted element: meta');tree.detachNode(node);return;}
      // The snapshot supplies its own encoding and CSP. Neither is a missing resource.
      if(get(node,'charset')||directive==='content-type'||directive==='content-security-policy'){tree.detachNode(node);return;}
    }
    if(tag==='base'||tag==='frame'||tag==='object'||tag==='embed'||tag==='portal'){warn(`Omitted element: ${tag}`);tree.detachNode(node);return;}
    if(tag==='iframe'){
      // Offline demos often assign srcdoc only after the user opens a dialog.
      // Keep that target without resolving any frame URL or relaxing frame-src.
      const src=get(node,'src')?.trim().toLowerCase();
      if(src&&src!=='about:blank'){warn('Omitted element: iframe');tree.detachNode(node);return;}
      remove(node,'src');
      const sandbox=get(node,'sandbox');
      const scripts=sandbox===undefined||sandbox.toLowerCase().split(/[\t\n\f\r ]+/).includes('allow-scripts');
      set(node,'sandbox',scripts?'allow-scripts':'');
      set(node,'referrerpolicy','no-referrer');
      remove(node,'allow');
      remove(node,'allowfullscreen');
    }
    if(tag==='link'){
      const rel=(get(node,'rel')||'').toLowerCase().split(/\s+/);
      const stylesheet=rel.includes('stylesheet');
      if(!stylesheet&&!rel.includes('icon')){warn('Omitted link resource');tree.detachNode(node);return;}
      const uri=await resource(path,get(node,'href')||'',stylesheet?'css':'asset',[]);
      if(!uri){tree.detachNode(node);return;}
      if(!stylesheet)set(node,'rel','icon');
      set(node,'href',uri);remove(node,'integrity');remove(node,'crossorigin');
    }
    if(tag==='script'){
      const type=(get(node,'type')||'').trim().toLowerCase();
      if(type==='module'||type==='importmap'){warn('JavaScript modules require a project preview');tree.detachNode(node);return;}
      const src=get(node,'src');if(src){const uri=await resource(path,src,'script',[]);if(uri){set(node,'src',uri);remove(node,'integrity');remove(node,'crossorigin');}else{tree.detachNode(node);return;}}
    }
    if(tag==='style'){try{const value=await css(text(node),path,[]);node.childNodes=[];tree.insertText(node,value.replace(/<\/style/gi,'\\3c /style'));}catch(error){if((error as any).code)throw error;warn('Invalid inline CSS');tree.detachNode(node);return;}}
    const style=get(node,'style');if(style!==undefined){try{set(node,'style',await css(style,path,[]));}catch(error){if((error as any).code)throw error;remove(node,'style');warn('Invalid style attribute');}}
    for(const attr of [...node.attrs]){
      if(['src','poster','background'].includes(attr.name)&&tag!=='script')attr.value=await resource(path,attr.value,'asset',[]);
      if(attr.name==='srcset'){const candidates=[];for(const candidate of parseSrcset(attr.value)){const uri=await resource(path,candidate.url,'asset',[]);if(uri)candidates.push(uri+(candidate.w?` ${candidate.w}w`:candidate.d?` ${candidate.d}x`:''));}attr.value=candidates.join(', ');}
      if((attr.name==='href'||attr.name==='xlink:href')&&tag!=='link'&&!attr.value.startsWith('#')){
        if((tag==='a'||tag==='area')&&get(node,'download')===undefined)rememberLink(attr.value);
        remove(node,attr.name);warn('Page navigation is unavailable in file preview');
      }
      if((attr.name==='srcdoc'&&tag!=='iframe')||['action','formaction','ping','manifest','codebase','archive'].includes(attr.name))remove(node,attr.name);
      if(attr.name==='autoplay')remove(node,attr.name);
    }
    if(tag==='template')await visit((node as DefaultTreeAdapterMap['template']).content);
  }
  if('childNodes' in node)for(const child of [...node.childNodes])await visit(child);
  }
  await visit(document);
  const html=document.childNodes.find((n):n is Element=>tree.isElementNode(n)&&n.tagName==='html')!;
  const head=html.childNodes.find((n):n is Element=>tree.isElementNode(n)&&n.tagName==='head')!;
  const meta=tree.createElement('meta','http://www.w3.org/1999/xhtml' as any,[{name:'http-equiv',value:'Content-Security-Policy'},{name:'content',value:HTML_POLICY}]);
  if(imageChannel){
    const loader=tree.createElement('script','http://www.w3.org/1999/xhtml' as any,[]);
    tree.insertText(loader,imageLoaderScript(imageChannel));
    if(head.childNodes[0])tree.insertBefore(head,loader,head.childNodes[0]);else tree.appendChild(head,loader);
  }
  // Keep both declarations ahead of potentially large embedded icons and CSS.
  const encoding=tree.createElement('meta','http://www.w3.org/1999/xhtml' as any,[{name:'charset',value:'utf-8'}]);
  for(const declaration of [encoding,meta]){
    if(head.childNodes[0])tree.insertBefore(head,declaration,head.childNodes[0]);else tree.appendChild(head,declaration);
  }
  // srcdoc inherits its parent's base URL. Keep fragment clicks inside this
  // document instead of loading the host app into the frame (Pocket compatibility).
  const anchors=tree.createElement('script','http://www.w3.org/1999/xhtml' as any,[]);
  // Some mobile Chromium hosts subtract the iframe offset a second time
  // when synthesizing a click. Correct only a stationary touch on a button
  // when the browser dispatches that click elsewhere. Never inspect the host.
  tree.insertText(anchors,`(()=>{
    let tap;
    document.addEventListener('pointerdown',e=>{
      const button=e.target.closest?.('button');
      tap=e.isTrusted&&e.pointerType==='touch'&&e.isPrimary&&button
        ?{button,x:e.clientX,y:e.clientY,id:e.pointerId,down:e}:null;
    },true);
    document.addEventListener('pointercancel',()=>{tap=null},true);
    document.addEventListener('contextmenu',()=>{tap=null},true);
    document.addEventListener('scroll',()=>{tap=null},true);
    document.addEventListener('pointerup',e=>{
      if(!tap||tap.id!==e.pointerId||Math.hypot(e.clientX-tap.x,e.clientY-tap.y)>8){tap=null;return}
      tap.time=e.timeStamp;
      tap.up=e;
    },true);
    // A displaced click above the top of the frame never reaches this
    // document. Only recover a short uncancelled tap on a non-form button.
    document.addEventListener('touchend',e=>{
      const t=tap;
      if(!e.isTrusted||!t?.time||e.touches.length||t.button.form||t.time-t.down.timeStamp>400)return;
      setTimeout(()=>{
        if(tap!==t||document.hidden||e.defaultPrevented||t.down.defaultPrevented||t.up.defaultPrevented||
           !t.button.contains(document.elementFromPoint(t.x,t.y)))return;
        tap=null;t.button.click();
      },500);
    },true);
    document.addEventListener('click',e=>{
      if(!tap)return;
      if(!e.isTrusted){if(tap.button.contains(e.target))tap=null;return}
      const t=tap;tap=null;
      if(!t.time||e.timeStamp-t.time>500||e.detail!==1||t.button.contains(e.target)||
         Math.hypot(e.clientX-t.x,e.clientY-t.y)<24||
         !t.button.contains(document.elementFromPoint(t.x,t.y)))return;
      e.preventDefault();e.stopImmediatePropagation();t.button.click();
    },true);
  })();`);
  tree.insertText(anchors,`if(location.href==='about:srcdoc')document.addEventListener('click',function(event){var node=event.target.closest&&event.target.closest('a[href^="#"]');if(!node)return;event.preventDefault();var id=node.getAttribute('href').slice(1);try{id=decodeURIComponent(id)}catch{}var target=document.getElementById(id);if(target)target.scrollIntoView();else if(!id)window.scrollTo(0,0);});`);
  tree.appendChild(head,anchors);
  const output=inline.restore(serialize(document));
  checkHtmlSize('snapshot',Buffer.byteLength(output),HTML_SNAPSHOT_BYTES);
  const bytes=Buffer.from(output);
  check();return {bytes,versions,warnings:[...warnings],links:[...links],version:main.version};
}
