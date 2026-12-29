import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';

const code='const value = 42;\n// 测试\n';
const button=(root,name)=>root.getByRole('button',{name,exact:true});

export function readingFixtures(folder){
  writeFileSync(join(folder,'reader.md'),[
    '# Reading report','[Checklist](#核对清单)','![Chart](photo.png)',
    '| Item | Count | Status |\n| --- | ---: | --- |\n| Preview | 2 | OK |',
    '~~~ts\n'+code+'~~~',
    ...Array.from({length:28},(_,i)=>'## Section '+(i+1)+'\n\nReview document navigation after opening other files.'),
    '## 核对清单','End of document','![Same chart](./photo.png)',
  ].join('\n\n'));
  writeFileSync(join(folder,'reader.ts'),Array.from({length:2400},(_,i)=>{
    const sample=i===4?'MARKER '+('const value = 9; '.repeat(32))+'MARKER':
      i===1124||i===2314?'MARKER':i%5===0?'long text '.repeat(25):'text';
    return '// '+(i+1)+' '+sample;
  }).join('\n'));
}

export async function verifyReadingUi({page,doc,open,menuAction,check}){
  const tab=name=>doc.getByRole('tab',{name,exact:true}).click();
  await open('reader.md');
  const markdown=doc.getByTestId('document-markdown'),area=doc.getByTestId('document-markdown-scroll');
  const pictures=markdown.getByTestId('markdown-image'),picture=pictures.first();
  const viewport=page.viewportSize();
  await pictures.nth(1).waitFor();
  assert.equal(await picture.locator('img').getAttribute('src'),await pictures.nth(1).locator('img').getAttribute('src'));
  check('Multiple Markdown references to the same local image share one validated object URL');
  await page.setViewportSize({width:360,height:800});
  await page.waitForFunction(()=>document.querySelector('[data-testid="document-markdown"]')?.clientWidth<=360);
  const image=picture.locator('img');
  await image.evaluate(img=>img.decode());
  const box=await image.boundingBox();
  assert.ok(Math.abs(box.width/box.height-640/360)<.01);
  assert.ok(await markdown.getByTestId('markdown-table').evaluate(table=>table.scrollWidth<=table.clientWidth+1));
  await picture.click();
  const dialog=page.getByTestId('markdown-image-dialog');
  await button(dialog,'Original size (100%)').click();
  await page.waitForFunction(()=>document.querySelector('[data-testid="lightbox-surface"] img')?.getBoundingClientRect().width===640);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.equal(await picture.evaluate(el=>el===document.activeElement),true);
  await button(markdown,'Copy code').click();
  await page.waitForFunction(expected=>navigator.clipboard.readText().then(value=>value===expected),code);
  await markdown.getByRole('link',{name:'Checklist'}).click();
  await page.waitForFunction(()=>{const el=document.querySelector('[data-testid="document-markdown-scroll"]');return el.scrollTop>500&&el.scrollHeight-el.clientHeight-el.scrollTop<2;});
  await button(doc,'Contents').click();
  await button(page.getByTestId('markdown-outline'),'Section 14').click();
  const section=markdown.getByText('Section 14',{exact:true});
  await page.waitForFunction(el=>{
    const y=el.getBoundingClientRect().top-el.closest('[data-testid="document-markdown-scroll"]').getBoundingClientRect().top;
    return y>=0&&y<30;
  },await section.elementHandle());
  await page.setViewportSize(viewport);
  await page.waitForFunction(()=>document.querySelector('[data-testid="document-markdown"]')?.clientWidth>400);
  const y=await area.evaluate(el=>el.scrollTop);
  assert.ok(y>500);
  const resumed=async()=>{
    await picture.locator('img').evaluate(img=>img.decode());
    await page.waitForFunction(expected=>Math.abs(document.querySelector('[data-testid="document-markdown-scroll"]').scrollTop-expected)<3,y);
  };
  await menuAction('Source');
  await doc.getByTestId('document-source-lines').waitFor();
  await menuAction('Preview');
  await resumed();
  check('Markdown fits short tables, opens inline images at 1:1, restores focus, copies code and navigates headings without losing the reading position');

  await open('guide.pdf');
  const pages=doc.getByTestId('document-pdf'),number=pages.getByLabel('Page number');
  await button(pages,'Next page').click();
  await button(pages,'Zoom in').click();
  await pages.getByText('125%').waitFor();
  await pages.locator('[data-testid="pdf-page"][data-ready="true"]').first().waitFor();
  assert.equal(await number.inputValue(),'2');
  await tab('reader.md');
  await resumed();
  await tab('guide.pdf');
  await pages.getByText('125%').waitFor();
  await pages.locator('[data-testid="pdf-page"][data-ready="true"]').first().waitFor();
  assert.equal(await number.inputValue(),'2');
  check('Switching between Markdown and PDF resumes the block, page and magnification');

  await open('photo.jpg');
  await button(doc,'Zoom in').click();
  await doc.getByText('150%',{exact:true}).waitFor();
  await button(doc,'Full screen').click();
  const photo=page.getByTestId('document-image-dialog');
  await photo.locator('img').waitFor();
  await page.keyboard.press('Escape');await photo.waitFor({state:'hidden'});
  await open('clip.mp4');
  const video=doc.getByTestId('document-video');
  await page.waitForFunction(()=>document.querySelector('[data-testid="document-video"]')?.readyState>=2);
  await video.evaluate(el=>{el.muted=true;el.currentTime=1.25;});
  await page.waitForFunction(()=>{const el=document.querySelector('[data-testid="document-video"]');return !el.seeking&&el.currentTime>1;});
  await tab('photo.jpg');
  await doc.getByText('150%',{exact:true}).waitFor();
  await tab('clip.mp4');
  await page.waitForFunction(()=>{
    const el=document.querySelector('[data-testid="document-video"]');
    return el?.readyState>=2&&el.paused&&Math.abs(el.currentTime-1.25)<.08;
  });
  check('Leaving the lightbox and switching tabs preserves image zoom and resumes local video paused');

  await open('reader.ts');
  await button(doc,'Find in loaded source').click();
  const search=doc.getByTestId('document-search'),input=search.getByRole('textbox');
  const expect=async(index,line)=>{
    await search.getByText(index+'/4',{exact:true}).waitFor();
    await page.waitForFunction(n=>{
      const gutter=document.querySelector('[data-document-line-number="'+n+'"]');
      if(!gutter)return false;
      const rect=gutter.getBoundingClientRect(),area=gutter.closest('[data-testid="document-source-lines"]').getBoundingClientRect();
      return rect.top>=area.top&&rect.top<area.bottom&&gutter.parentElement.style.backgroundColor;
    },line);
  };
  await input.fill('MARKER');
  await expect(1,5);
  await button(search,'Next match').click();
  await expect(2,5);
  await page.waitForFunction(()=>document.querySelector('[data-testid="document-source-lines"]').scrollLeft>1000);
  await input.press('Enter');
  await expect(3,1125);
  await input.press('Shift+Enter');
  await expect(2,5);
  await button(search,'Previous match').click();
  await expect(1,5);
  await menuAction('Wrap');await page.keyboard.press('Escape');
  await input.press('Shift+Enter');
  await expect(4,2315);
  await button(search,'Previous match').click();
  await expect(3,1125);
  await input.fill('// 1125 MARKER');
  await search.getByText('1/1',{exact:true}).waitFor();
  await doc.getByTestId('document-source-lines').evaluate(el=>el.scrollTop=0);
  await input.press('Enter');
  await page.waitForFunction(()=>{
    const el=document.querySelector('[data-document-line-number="1125"]');
    if(!el)return false;
    const box=el.closest('[data-testid="document-source-lines"]').getBoundingClientRect();
    const top=el.getBoundingClientRect().top;
    return top>=box.top&&top<box.bottom;
  });
  await input.press('Escape');await search.waitFor({state:'hidden'});
  await menuAction('No wrap');await page.keyboard.press('Escape');
  check('Search counts repeated hits in the same line, reveals a distant column, and jumps both ways through thousands of wrapped lines');
}
