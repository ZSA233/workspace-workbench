import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,rm,writeFile,truncate,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {previewBytes,previewKind,previewPanels} from '../shared/preview-registry.ts';
import {languageForPath} from '../shared/code-syntax.ts';
import {documentMedia} from '../shared/document-media.ts';
import {nativeDocuments} from '../server/native-document.ts';
import {nativeDocumentInput} from '../shared/native-document.ts';
import {buildHtml} from '../server/backend/html-preview-builder.ts';

test('registered extensions have one viewer and consistent source language',()=>{
  const all=previewPanels.flatMap(p=>[...p.extensions]);
  assert.equal(new Set(all).size,all.length);
  for(const panel of previewPanels)for(const ext of panel.extensions){
    const path='folder/Report.'+ext.toUpperCase();
    assert.equal(previewKind(path),panel.kind);
    if(panel.kind==='markdown')assert.equal(languageForPath(path),'markdown');
    if(panel.kind==='html')assert.equal(languageForPath(path),'markup');
  }
  assert.equal(previewKind('foo.mp4/file'),'source');
  assert.equal(documentMedia(Buffer.from('text'),'video.mp4'),undefined);
  assert.equal(documentMedia(Buffer.from('RIFF0000WEBP'),'x.bin')?.mime,'image/webp');
  assert.equal(documentMedia(Buffer.from('49492a00','hex'),'x.tif')?.mime,'image/tiff');
  assert.equal(documentMedia(Buffer.from('ff0a','hex'),'x.jxl')?.mime,'image/jxl');
});
test('HTML packages local video, posters and images above the former per-resource limit',async()=>{
  const files:Record<string,Buffer>={
    'index.html':Buffer.from('<video controls autoplay poster="pic.webp"><source src="clip.MP4"><source src="clip.webm"></video>'),
    'pic.webp':Buffer.alloc(5*1024**2),'clip.MP4':Buffer.from('mp4'),'clip.webm':Buffer.from('webm'),
  };
  const result=await buildHtml({key:'test',read:async path=>({bytes:files[path],version:'v1'}),stat:async()=> 'v1'},'index.html',new AbortController().signal);
  assert.deepEqual(result.warnings,[]);
  const text=result.bytes.toString();
  for(const type of ['image/webp','video/mp4','video/webm'])assert.ok(text.includes('data:'+type+';base64,'));
  assert.ok(!text.includes('autoplay'));
});
test('session reader rechecks roots and versions, shares Markdown parser and restricts range reads',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'wb-preview-'));
  let root=dir;
  const host:any={run:(fn:any)=>fn({workspaces:{ref:()=>({refresh:async()=>({workspaceDirectory:root})})}})};
  const service=nativeDocuments(host,null);
  const call=async(path:string,request?:object):Promise<any>=>service.handle(nativeDocumentInput.parse({workspaceId:'chat',path,request}));
  try{
    const path='first.md',movie='test.mp4';
    await writeFile(join(dir,path),'# Session\n\n![test](pic.webp)');
    await writeFile(join(dir,'pic.webp'),'RIFF0000WEBP');
    await truncate(join(dir,'pic.webp'),6*1024**2);
    const {instance}=await call(path),scope={workspaceId:'chat',instance,path};
    const page=await call(path,{...scope,action:'document'});
    const syntax=await call(path,{...scope,action:'document-syntax',version:page.version,markdown:true});
    assert.ok(syntax.markdown.length);
    const asset={...scope,action:'document-asset',path:'pic.webp'};
    assert.equal((await call(path,asset)).size,6*1024**2);
    await symlink(join(dir,'pic.webp'),join(dir,'link.webp'));
    for(const name of ['link.webp','../private','.git/config'])await assert.rejects(call(path,{...asset,path:name}));
    await writeFile(join(dir,movie),Buffer.from('000000186674797069736f6d0000020069736f6d69736f32','hex'));
    await truncate(join(dir,movie),previewBytes.video+1024);
    const video=await call(movie,{...scope,path:movie,action:'document'});
    const request={...scope,path:movie,version:video.version,action:'document-media',offset:previewBytes.video};
    await assert.rejects(call(movie,request),{code:'media_preview_limit'});
    const part=await call(movie,{...request,stream:true});
    assert.equal(part.eof,true);assert.equal(Buffer.from(part.data,'base64').length,1024);
    await truncate(join(dir,movie),100);
    await assert.rejects(call(movie,{...request,stream:true}),{code:'file_source_changed'});
    root=tmpdir();
    await assert.rejects(call(path,{...scope,action:'document'}),{code:'workspace_instance_changed'});
  }finally{await service.close();await rm(dir,{recursive:true,force:true});}
});

test('inline Base64 above 32 MiB survives the HTML tokenizer and counts against the snapshot',async()=>{
  const payload='Ab+/'.repeat(9*1024**2);
  const bytes=Buffer.from('<img alt="图片" src="data:image/webp;base64,'+payload+'">');
  const page=await buildHtml({key:'inline',read:async()=>({bytes,version:'1'}),stat:async()=>'1'},'p.html',new AbortController().signal);
  assert.ok(page.bytes.includes(bytes));
});
