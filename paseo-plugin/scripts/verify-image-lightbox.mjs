import assert from 'node:assert/strict';

// Fit depends on the window. Check both the relative zoom step and the
// on-screen ratio of CSS pixels to original pixels, including small images.
export async function verifyGalleryZoom(page,dialog,factor){
  const surface=dialog.getByTestId('lightbox-surface');
  await surface.locator('img').waitFor();
  await page.waitForFunction(({el,factor})=>{
    const img=el.querySelector('img');
    if(!img?.naturalWidth)return false;
    const fit=Math.min((el.clientWidth-16)/img.naturalWidth,(el.clientHeight-16)/img.naturalHeight);
    const scale=img.getBoundingClientRect().width/img.naturalWidth;
    return Math.abs(scale-fit*factor)<.001;
  },{el:await surface.elementHandle(),factor});
  const actual=await surface.locator('img').evaluate(img=>img.getBoundingClientRect().width/img.naturalWidth);
  await dialog.getByText(Math.round(actual*100)+'%',{exact:true}).waitFor();
}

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
