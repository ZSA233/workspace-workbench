import assert from 'node:assert/strict';
import {join} from 'node:path';

export const sourceSelectionFixture=[
  'namespace PreviewFixture;', '', '/// <summary> '+('LongComment_0123456789 '.repeat(20)),
  'public static class Source {', '    public const int Value = 123456789;',
  '\tpublic static string Message => "中文🙂 mixed text";', '',
  '    public static bool Active => true;', '}',
  ...Array.from({length:180},(_,i)=>'// line '+(i+10)),
];

/** Actual rendered source and system clipboard, rather than style-string assertions. */
export async function verifySourceSelectionUi({page,doc,open,menuAction,output,check,report,name='source-selection.cs'}){
  const lines=sourceSelectionFixture,viewport=page.viewportSize();
  await open(name);await doc.getByTestId('document-source-lines').waitFor();
  // Wait for syntax highlighting to replace the initial plain text before selecting a DOM range.
  await doc.getByTestId('document-code-text').first().locator('span').first().waitFor({timeout:5000});
  await page.evaluate(()=>document.activeElement?.blur());
  const geometry=()=>doc.getByTestId('document-code-line').evaluateAll(rows=>rows.slice(0,9).map(row=>{
    const gutter=row.children[0],body=row.children[1],g=gutter.getBoundingClientRect(),b=body.getBoundingClientRect();
    return{width:g.width,codeOffset:b.x-g.x,label:gutter.getAttribute('data-document-line-number'),generated:getComputedStyle(gutter,'::before').content,text:gutter.textContent};
  }));
  const aligned=rows=>{
    assert.equal(rows.length,9);
    rows.forEach((row,index)=>{assert.ok(Math.abs(row.width-64)<.5);assert.ok(Math.abs(row.codeOffset-64)<.5);assert.equal(row.label,String(index+1));assert.equal(row.generated,JSON.stringify(String(index+1)));assert.equal(row.text,'');});
  };
  const select=async(startLine,startOffset,endLine,endOffset,reverse=false,gutter=false)=>{
    await doc.getByTestId('document-source-lines').evaluate((root,input)=>{
      const rows=root.querySelectorAll('[data-testid="document-code-line"]');
      const at=(node,offset)=>{const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);let text,last;while(text=walker.nextNode()){last=text;if(offset<=text.length)return[text,offset];offset-=text.length;}return last?[last,last.length]:[node,0];};
      const[a,ao]=input.gutter?[rows[input.startLine],0]:at(rows[input.startLine].children[1],input.startOffset),[b,bo]=at(rows[input.endLine].children[1],input.endOffset);
      const selection=getSelection();selection.removeAllRanges();selection.setBaseAndExtent(input.reverse?b:a,input.reverse?bo:ao,input.reverse?a:b,input.reverse?ao:bo);
    },{startLine,startOffset,endLine,endOffset,reverse,gutter});
    await page.keyboard.press('ControlOrMeta+c');return page.evaluate(()=>navigator.clipboard.readText());
  };
  const initial=await geometry();aligned(initial);report.sourceSelection={nowrap:initial};
  const edge=await doc.getByTestId('document-source-lines').evaluate(async root=>{
    let scroll=root;
    while(scroll&&!(scroll.scrollWidth>scroll.clientWidth+100&&['auto','scroll'].includes(getComputedStyle(scroll).overflowX)))scroll=scroll.parentElement;
    if(!scroll)throw Error('Horizontal source scroll container missing');
    scroll.scrollLeft=scroll.scrollWidth;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const code=root.querySelectorAll('[data-testid="document-code-line"]')[2].children[1],walker=document.createTreeWalker(code,NodeFilter.SHOW_TEXT);
    let text,last;while(text=walker.nextNode())if(text.length)last=text;
    const range=document.createRange();range.setStart(last,last.length-1);range.setEnd(last,last.length);
    const viewport=scroll.getBoundingClientRect(),end=range.getBoundingClientRect();
    const result={viewportRight:viewport.right,codeRight:end.right,scrollLeft:scroll.scrollLeft,scrollWidth:scroll.scrollWidth};
    scroll.scrollLeft=0;await new Promise(resolve=>requestAnimationFrame(resolve));return result;
  });
  report.sourceSelection.horizontal=edge;assert.ok(edge.codeRight<=edge.viewportRight+1,'the long source line must remain readable through its final character');
  assert.equal(await select(0,0,7,lines[7].length),lines.slice(0,8).join('\n'));
  const partial=[lines[3].slice(7),lines[4],lines[5].slice(0,18)].join('\n');
  assert.equal(await select(3,7,5,18),partial);assert.equal(await select(3,7,5,18,true),partial);
  assert.equal(await select(3,0,7,lines[7].length,false,true),lines.slice(3,8).join('\n'));
  check('Source copy excludes decorative line numbers and preserves partial/reverse ranges, blank lines, tabs and numeric code');
  const points=await doc.getByTestId('document-source-lines').evaluate(root=>{
    const rows=root.querySelectorAll('[data-testid="document-code-line"]');
    const point=(row,last)=>{const walker=document.createTreeWalker(row.children[1],NodeFilter.SHOW_TEXT);let n,node;while(n=walker.nextNode()){if(!n.length)continue;node=n;if(!last)break;}const range=document.createRange();range.setStart(node,last?node.length-1:0);range.setEnd(node,last?node.length:1);const r=range.getBoundingClientRect();return{x:last?r.right+1:r.x+1,y:r.y+r.height/2};};
    return{start:point(rows[3],false),end:point(rows[7],true)};
  });
  await page.mouse.move(points.start.x,points.start.y);await page.mouse.down();await page.mouse.move(points.end.x,points.end.y,{steps:20});await page.mouse.up();await page.keyboard.press('ControlOrMeta+c');
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),lines.slice(3,8).join('\n'));
  check('Actual mouse drag copies the exact selected code while leaving gutter numbers out');
  await doc.screenshot({path:join(output,'source-selection-desktop.png')});
  report.screenshots.push('source-selection-desktop.png');
  await menuAction('Wrap');await page.keyboard.press('Escape');aligned(await geometry());
  assert.equal(await select(0,0,7,lines[7].length),lines.slice(0,8).join('\n'));
  await page.setViewportSize({width:390,height:950});await page.waitForTimeout(150);aligned(await geometry());
  assert.equal(await select(3,7,5,18),partial);await page.evaluate(()=>getSelection()?.removeAllRanges());
  await doc.screenshot({path:join(output,'source-selection-mobile.png')});report.screenshots.push('source-selection-mobile.png');
  check('Soft wrapping and a 390px viewport keep the gutter aligned and preserve logical source lines on copy');
  await page.setViewportSize(viewport);await menuAction('No wrap');await page.keyboard.press('Escape');
}
