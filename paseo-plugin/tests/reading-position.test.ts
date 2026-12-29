import assert from 'node:assert/strict';
import test from 'node:test';
import {createDocumentReader,clearDocumentCache,evictDocumentCache} from '../client/document-reader.ts';
import {documentTabLabels} from '../client/document-tab-labels.ts';
import {sourceLayout} from '../client/source-layout.ts';
import {findSourceMatches} from '../client/source-search.ts';
import {createMarkdownImages} from '../client/markdown-assets.ts';
import {markdownModel,decodeAnchor,tableWidth} from '../client/markdown-model.ts';
import {fittedMedia,mediaFocus,restoreMedia} from '../client/media-geometry.ts';
import type {MarkdownNode} from '../shared/document.ts';

function documentFixture(id:string,path='notes.md'){
  const scope={workspaceId:'main',instance:'one',path},key=id+'\0'+JSON.stringify([id,'main','one',path]);
  let version='v1';
  const read=async(input:Record<string,unknown>)=>{
    if(input.action==='document-stat'&&input.version!==version)throw Object.assign(Error('file changed'),{code:'file_source_changed'});
    return {...scope,version,text:'text',binary:false,eof:true};
  };
  return {key,open:()=>createDocumentReader(key,scope,read),change:()=>{version='v2';}};
}

test('reading anchors survive switching files and modes, but not an explicit close or a new revision of the file',async()=>{
  const f=documentFixture('reading'),first=f.open();
  await first.load();
  const value={source:{row:44,within:5},markdown:{y:800,block:21,inset:50}};
  Object.assign(first.position,value);
  first.setMode('source');
  first.close();
  const next=f.open();
  await next.load();
  assert.deepEqual(next.position,value);
  assert.equal(next.state.mode,'source');
  next.setMode('preview');
  await next.load(true);
  assert.deepEqual(next.position,value);
  f.change();
  await next.validate();
  assert.equal(next.state.changed,true);
  await next.load(true);
  assert.equal(next.state.page?.version,'v2');
  assert.deepEqual(next.position,{});
  next.position.source={row:9,within:1};
  evictDocumentCache(f.key);
  next.close();
  const again=f.open();
  assert.deepEqual(again.position,{});
  assert.equal(again.state.page,undefined);
  again.close();
});

test('closing an unrelated tab cannot invalidate a different open reader or resurrect a closed one',async()=>{
  const a=documentFixture('tabs','a.pdf'),b=documentFixture('tabs','b.pdf');
  const first=a.open(),second=b.open();
  await Promise.all([first.load(),second.load()]);
  first.position.pdf={n:5,u:.3,v:.45,zoom:1.25};
  evictDocumentCache(b.key);
  second.close();first.close();
  const restored=a.open();
  await restored.load();
  assert.deepEqual(restored.position.pdf,{n:5,u:.3,v:.45,zoom:1.25});
  assert.equal(b.open().state.page,undefined);
  clearDocumentCache('tabs','main');
  restored.close();
  assert.equal(a.open().state.page,undefined);
});

test('a replacement has the latest position even if constructed before the old view is torn down',async()=>{
  const f=documentFixture('overlap','clip.mp4');
  const initial=f.open();await initial.load();initial.position.videoTime=2;initial.close();
  const old=f.open();await old.load();old.position.videoTime=6;
  const current=f.open();
  old.close();await current.load();
  assert.equal(current.position.videoTime,6);
  const other=f.open();await other.load();
  current.position.videoTime=8;other.position.videoTime=12;
  other.close();current.close();
  assert.equal(f.open().position.videoTime,12);
  clearDocumentCache('overlap');
});

test('search counts every literal occurrence, including repeated hits and UTF-16 offsets',()=>{
  const found=findSourceMatches(['🎨x+y X+Y','','xxxy','x+y'],'x+y');
  assert.equal(found.count,3);
  assert.deepEqual(found.at(0),{line:0,range:[2,5]});
  assert.deepEqual(found.at(1),{line:0,range:[6,9]});
  assert.deepEqual(found.at(2),{line:3,range:[0,3]});
  assert.equal(found.at(3),undefined);
  assert.equal(findSourceMatches(['text'],'').count,0);
  const special='[a-z](.)\\{}|^$?*+';
  assert.equal(findSourceMatches([special],special).count,1);
  const dense=findSourceMatches(['a'.repeat(250000)],'a');
  assert.equal(dense.count,250000);
  assert.deepEqual(dense.at(249999),{line:0,range:[249999,250000]});
});

test('wrapping and row measurements remap reading anchors without rendering every intermediate line',()=>{
  const lines=Array.from({length:2400},(_,n)=>n%5===0?'界'.repeat(140):'short');
  const normal=sourceLayout(lines,360,14,false,{});
  const wrapped=sourceLayout(lines,360,14,true,{0:200});
  const narrow=sourceLayout(lines,320,16,true,{0:240,5:98});
  for(const model of [normal,wrapped,narrow]){
    for(const row of [0,1,32,1124,2314,2399]){
      const anchor={row,within:7};
      assert.deepEqual(model.anchor(model.offset(anchor)),anchor);
    }
  }
  assert.equal(wrapped.item(null,1).offset,200);
  assert.ok(wrapped.offset({row:1124,within:0})>normal.offset({row:1124,within:0}));
});

test('heading anchors handle localized and repeated headings without modifying the input tokens',()=>{
  const tokens:MarkdownNode[]=[];
  for(const title of ['阅读 说明','阅读 说明','阅读 说明-1','Links & notes']){
    tokens.push({type:'heading_open',tag:'h2',level:1,content:''},{type:'inline',tag:'',level:0,content:title,children:[{type:'text',tag:'',content:title}]},
      {type:'heading_close',tag:'h2',level:-1,content:''});
  }
  const {blocks,headings}=markdownModel(tokens);
  assert.equal(blocks.length,4);
  assert.equal(tokens.length,12);
  assert.deepEqual(headings.map(h=>h.anchor),['阅读-说明','阅读-说明-1','阅读-说明-1-1','links--notes']);
  assert.equal(decodeAnchor(encodeURIComponent('阅读-说明')),'阅读-说明');
  assert.equal(decodeAnchor('%zz'),'');
  const table=(count:number)=>({...blocks[0],nodes:[{...blocks[0],type:'thead_open',nodes:[{...blocks[0],nodes:Array(count).fill(blocks[0])}]}]});
  assert.ok(tableWidth(table(3),14)<=288);
  assert.ok(tableWidth(table(6),14)>360);
});

test('a fitted image adapts to the new panel while deliberate zoom and pan preserve the centre',()=>{
  const g={contentWidth:1080,contentHeight:620,width:360,height:700};
  assert.equal(mediaFocus(fittedMedia(g),g),undefined);
  const view={scale:1.5,x:75,y:10,automatic:false},focus=mediaFocus(view,g)!;
  assert.deepEqual(restoreMedia(focus,{...g,width:320,height:680}),view);
  assert.deepEqual(restoreMedia(focus,{...g,width:2000,height:1500}),{...view,x:0,y:0});
});

test('unique filenames remain short and only collisions show a distinguishing folder or workspace',()=>{
  const labels=documentTabLabels(['src/client/index.ts','lib/client/index.ts','docs/guide.md','lib/helpers/index.ts','README.md','README.md']
    .map((path,i)=>({path,workspaceName:i===5?'Review':'Main'})));
  assert.deepEqual(labels,[{name:'index.ts',hint:'src/client'},{name:'index.ts',hint:'lib/client'},
    {name:'guide.md'},{name:'index.ts',hint:'helpers'},{name:'README.md',hint:'Main'},{name:'README.md',hint:'Review'}]);
});

test('unchanged foreground checks coalesce without redrawing the reader',async()=>{
  const scope={workspaceId:'main',instance:'one',path:'long.md'};
  let checks=0,updates=0;
  const reader=createDocumentReader('quiet\0one',scope,async input=>{
    if(input.action==='document-stat')checks++;
    return {...scope,version:'v1',text:'text',binary:false,eof:true};
  });
  await reader.load();
  const initial=reader.snapshot();
  reader.subscribe(()=>updates++);
  await Promise.all([reader.validate(),reader.validate()]);
  assert.equal(checks,1);
  assert.equal(updates,0);
  assert.equal(initial,reader.snapshot());
  reader.close();clearDocumentCache('quiet');
});

function image(offset=0,size=3,version='one'){
  const bytes=Buffer.from([1,2,3]);
  return {offset,size,version,data:bytes.toString('base64'),mime:'image/png',nextOffset:offset+3,eof:offset+3===size};
}
test('a single Markdown render shares repeated references, limits concurrency and releases every URL',async()=>{
  let calls=0,active=0,peak=0;
  const images=createMarkdownImages(async()=>{
    calls++;peak=Math.max(peak,++active);
    await new Promise(resolve=>setTimeout(resolve,2));active--;
    return image();
  });
  const first=images.get('same.png');
  assert.equal(first,images.get('same.png'));
  const urls=await Promise.all([first,...Array.from({length:9},(_,n)=>images.get(n+'.png'))]);
  assert.equal(calls,10);
  assert.equal(peak,3);
  assert.deepEqual(new Uint8Array(await (await fetch(urls[0])).arrayBuffer()),new Uint8Array([1,2,3]));
  images.clear();
  await assert.rejects(fetch(urls[0]));
  const next=await images.get('same.png');
  assert.notEqual(next,urls[0]);images.clear();
});

test('closing Markdown cancels queued reads and rejects late chunks or a new image version',async()=>{
  let calls=0;
  const images=createMarkdownImages(async()=>{calls++;return image();});
  const pending=Array.from({length:10},(_,n)=>images.get(n+'.png'));
  images.clear();
  const outcomes=await Promise.allSettled(pending);
  assert.equal(calls,3);
  assert.ok(outcomes.every(result=>result.status==='rejected'));
  const changed=createMarkdownImages(async(_,offset)=>image(offset,6,offset?'two':'one'));
  await assert.rejects(changed.get('photo.png'),/Image changed/);
  changed.clear();
  const tooLarge=createMarkdownImages(async()=>image(0,33*1024*1024));
  await assert.rejects(tooLarge.get('large.png'),/Invalid inline image/);
  tooLarge.clear();
});

test('activating a cached tab still rechecks its version, and publishes only a change or an error',async()=>{
  const f=documentFixture('warm-tab');
  const initial=f.open();await initial.load();initial.close();
  const warm=f.open();
  let updates=0;
  warm.subscribe(()=>updates++);
  await warm.load();assert.equal(updates,0);warm.close();
  f.change();
  const stale=f.open();stale.subscribe(()=>updates++);
  await stale.load();
  assert.equal(updates,1);assert.equal(stale.state.changed,true);
  stale.close();clearDocumentCache('warm-tab');
});
