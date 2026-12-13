import test from 'node:test';
import assert from 'node:assert/strict';
import {flattenOutline,outlineTarget,pdfLayout,wheelZoom,gap} from '../client/pdf-layout.ts';

test('only Ctrl/Command wheel zooms, ordinary wheel scrolls, bounded at 25–800%',()=>{
  const event={ctrlKey:false,metaKey:false,shiftKey:false,altKey:false,deltaY:-80,deltaMode:0};
  assert.equal(wheelZoom(event,1,500),undefined);
  assert.ok(wheelZoom({...event,ctrlKey:true},1,500)!>1);
  assert.ok(wheelZoom({...event,metaKey:true,deltaY:40},1,500)!<1);
  assert.equal(wheelZoom({...event,ctrlKey:true,shiftKey:true},1,500),undefined);
  assert.equal(wheelZoom({...event,ctrlKey:true},8,500),8);
  assert.equal(wheelZoom({...event,ctrlKey:true,deltaY:120},.25,500),.25);
});
test('mixed page sizes and delayed measurements preserve the point under the cursor',()=>{
  const sizes=new Map([[1,1.4],[3,.65]]);
  const a=pdfLayout(500,824,1,sizes);
  assert.equal(a.top(2)-a.top(1),a.height(1)+gap);
  assert.equal(a.at(-1),1);assert.equal(a.at(a.total),500);
  const point=a.anchor(a.left+a.width*.3,a.top(3)+a.height(3)*.75);
  assert.equal(point.n,3);
  sizes.set(2,.7);
  const b=pdfLayout(500,424,4,sizes);
  assert.deepEqual(b.anchor(b.left+b.width*point.u,b.top(point.n)+b.height(point.n)*point.v),point);
  assert.equal(b.at(b.top(369)),369);
});
test('nested bookmarks resolve explicit and named destinations but never external actions',async()=>{
  const dest=[{num:42},{name:'XYZ'},0,150,null];
  const rows=flattenOutline([{title:'A',dest:null,items:[{title:'B',dest:'chapter',items:[]}]},{title:'C',dest:[0],items:[]}]);
  assert.deepEqual(rows.map(r=>[r.title,r.depth]),[['A',0],['B',1],['C',0]]);
  const doc:any={numPages:5,getDestination:async(name:string)=>name==='chapter'?dest:null,getPageIndex:async()=>2,
    getPage:async()=>({getViewport:()=>({height:200,convertToViewportPoint:()=>[0,50]})})};
  assert.deepEqual(await outlineTarget(doc,rows[1].dest),{number:3,fraction:.25});
  assert.deepEqual(await outlineTarget(doc,[0]),{number:1,fraction:0});
  for(const d of [null,[10],[-1],'https://invalid.test'])assert.equal(await outlineTarget(doc,d),undefined);
});
