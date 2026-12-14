import assert from 'node:assert/strict';

export async function verifyImageLightbox(page,dialog){
  const surface=dialog.getByTestId('lightbox-surface');
  const image=surface.locator('img');
  await image.waitFor();
  await image.evaluate(async el=>{
    await el.decode();
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
  const screen=page.viewportSize(),box=await dialog.boundingBox();
  assert.ok(Math.abs(box.x)<1&&Math.abs(box.y)<1&&Math.abs(box.width-screen.width)<1&&Math.abs(box.height-screen.height)<1);
  const before=await image.boundingBox(),area=await surface.boundingBox();
  assert.ok(before.width<=area.width&&before.height<=area.height);
  const x=area.x+area.width/2,y=area.y+area.height/2;
  await page.mouse.click(x,y);
  assert.ok(await dialog.isVisible(),'A click on the picture must not dismiss it');
  await page.mouse.wheel(0,-420);
  await page.waitForFunction(w=>document.querySelector('[data-testid=lightbox-surface] img')?.getBoundingClientRect().width>w*1.5,before.width);
  const enlarged=await image.boundingBox();
  await page.mouse.down();
  await page.mouse.move(x+64,y+48,{steps:8});
  await page.mouse.up();
  await page.waitForFunction(({x,y})=>{
    const b=document.querySelector('[data-testid=lightbox-surface] img')?.getBoundingClientRect();
    return b&&(b.x>x+20||b.y>y+20);
  },enlarged);
  assert.ok(await dialog.isVisible());
  await page.mouse.wheel(0,420);
  await page.waitForFunction(w=>Math.abs(document.querySelector('[data-testid=lightbox-surface] img').getBoundingClientRect().width-w)<2,before.width);
  await dialog.getByRole('button',{name:'适应窗口',exact:true}).click();
}
