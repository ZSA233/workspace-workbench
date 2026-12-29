import {createElement,useEffect,useRef,useState} from 'react';
import type {PDFDocumentProxy} from 'pdfjs-dist/build/pdf.min.mjs';
import {workbenchTones} from './theme';
import {flattenOutline,outlineTarget} from './pdf-layout';

type Props={doc:PDFDocumentProxy;page:number;colors:any;zh:boolean;go(n:number,fraction?:number):void;close():void};
export function PdfContents({doc,page,colors:c,zh,go,close}:Props){
  const [rows,setRows]=useState<ReturnType<typeof flattenOutline>>(),[missing,setMissing]=useState(false);
  const [start,setStart]=useState(()=>Math.floor((page-1)/100)*100+1);
  const generation=useRef(0);
  useEffect(()=>{
    let live=true;
    void doc.getOutline().then(items=>{if(live)setRows(flattenOutline(items||[]));}).catch(()=>{if(live)setRows([]);});
    return()=>{live=false;generation.current++;};
  },[doc]);
  const choose=async(dest:NonNullable<typeof rows>[number]['dest'])=>{
    const id=++generation.current;
    setMissing(false);
    const target=await outlineTarget(doc,dest).catch(()=>undefined);
    if(generation.current!==id)return;
    if(target)go(target.number,target.fraction);else setMissing(true);
  };
  const tones=workbenchTones(c);
  const button={background:'transparent',color:c.foreground,border:'none',borderRadius:4,padding:8,minWidth:38,minHeight:38,cursor:'pointer',fontSize:13};
  const end=Math.min(start+99,doc.numPages);
  return createElement('div',{style:{position:'absolute',inset:0,zIndex:1,background:'#0002'},onClick:(e:any)=>{if(e.target===e.currentTarget)close();},onKeyDown:(e:any)=>{if(e.key==='Escape')close();}},
    createElement('nav',{'data-testid':'pdf-contents','aria-label':zh?'文档目录':'Document contents',
      style:{width:'min(300px, 92%)',height:'100%',background:c.surface0,color:c.foreground,overflowY:'auto',overscrollBehavior:'contain',boxShadow:'2px 0 8px #0002',padding:12,boxSizing:'border-box',fontSize:13}},
      createElement('div',{style:{position:'sticky',top:-12,zIndex:1,background:c.surface0,display:'flex',alignItems:'center',justifyContent:'space-between',borderBottom:'1px solid '+c.border,paddingBlock:4,marginBottom:6}},
        createElement('strong',null,zh?'目录':'Contents'),
        createElement('button',{autoFocus:true,style:button,onClick:close,'aria-label':zh?'关闭目录':'Close contents'},'×')),
      missing?createElement('p',{role:'status',style:{color:c.foregroundMuted}},zh?'无法定位此书签，请选择页码。':'Bookmark unavailable. Choose a page below.'):null,
      rows===undefined?'…':rows.length?rows.map(({title,dest,depth},i)=>
        createElement('button',{key:i,style:{...button,display:'block',textAlign:'left',width:'100%',overflowWrap:'anywhere',paddingLeft:8+Math.min(depth,8)*12,opacity:dest?1:.65},
          disabled:!dest,onClick:()=>void choose(dest)},title)):
        createElement('p',{style:{color:c.foregroundMuted}},zh?'此 PDF 没有书签，可按页码跳转。':'No bookmarks. Jump to a page below.'),
      createElement('div',{style:{display:'flex',alignItems:'center',gap:8,borderTop:'1px solid '+c.border,marginTop:8,paddingBlock:8}},
        createElement('strong',{style:{flex:1}},zh?'页码':'Pages'),
        start>1?createElement('button',{style:button,onClick:()=>setStart(start-100)},'‹'):null,
        doc.numPages>100?start+'–'+end:null,
        end<doc.numPages?createElement('button',{style:button,onClick:()=>setStart(start+100)},'›'):null),
      createElement('div',{style:{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(44px,1fr))',gap:5}},
        Array.from({length:end-start+1},(_,i)=>createElement('button',{key:i,style:{...button,background:page===i+start?tones.selected:c.surface1,color:page===i+start?tones.blue:c.foreground,border:'1px solid '+(page===i+start?tones.blue:c.border)},'aria-current':page===i+start?'page':undefined,onClick:()=>go(i+start)},i+start)))));
}
