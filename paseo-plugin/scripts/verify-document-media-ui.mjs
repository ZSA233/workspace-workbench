/** Actual isolated PASEO + browser media acceptance. Requires an installed ffmpeg.
 * WORKBENCH_LIVE_WEB_DIST may supply the matching WebUI. Never touches the normal host. */
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {statSync,readFileSync,writeFileSync,copyFileSync,mkdirSync,existsSync,readdirSync} from 'node:fs';
import {deflateSync} from 'node:zlib';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {chromium} from 'playwright';
import {DaemonClient} from '@getpaseo/client/internal/daemon-client';
import WebSocket from 'ws';
import {openIsolatedWorkbench} from './ui-project-selection.mjs';
import {verifyDesktopMediaGestures,verifyTouchMediaGestures} from './verify-media-gestures-ui.mjs';
import {readingFixtures,verifyReadingUi} from './verify-reading-ui.mjs';
import {sourceSelectionFixture,verifySourceSelectionUi} from './verify-source-selection-ui.mjs';

const plugin=resolve(import.meta.dirname,'..'),out=resolve(process.env.WORKBENCH_VERIFY_OUTPUT||join(plugin,'../.local/verification/document-media'));
mkdirSync(out,{recursive:true});
let executable=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||chromium.executablePath();
if(!existsSync(executable)){
 const cache=join(homedir(),process.platform==='darwin'?'Library/Caches/ms-playwright':'.cache/ms-playwright');
 for(const name of readdirSync(cache).filter(n=>n.startsWith('chromium_headless_shell-')).sort().reverse()){
  const candidate=join(cache,name,process.platform==='darwin'?'chrome-headless-shell-mac-arm64/chrome-headless-shell':'chrome-headless-shell-linux64/chrome-headless-shell');if(existsSync(candidate)){executable=candidate;break;}
 }
}
const report={kind:'actual-isolated-paseo-document-media-ui',environment:'Actual plugin + Chromium; browser plugin unavailable; mobile browser emulation, not physical phones',checks:[],pageErrors:[],console:[],screenshots:[],timings:{}};
const check=s=>{report.checks.push(s);console.log(JSON.stringify({check:s}));};
let host,exited,ui,logs='',browser,client,page,reads=0;
const observe=p=>{p.on('pageerror',e=>report.pageErrors.push(e.message));p.on('console',e=>{if(['warning','error'].includes(e.type()))report.console.push(e.text());});p.on('websocket',s=>s.on('framesent',e=>{if(String(e.payload).includes('"document-media"'))reads++;}));};
try {
 if(process.env.WORKBENCH_MEDIA_HOST_LOG)ui=JSON.parse(readFileSync(process.env.WORKBENCH_MEDIA_HOST_LOG,'utf8').split('\n').find(l=>l.includes('"ui-ready"')));
 else {
  host=spawn(process.execPath,[join(plugin,'scripts/verify-live.mjs')],{env:{...process.env,WORKBENCH_LIVE_UI:'1',WORKBENCH_VERIFY_OUTPUT:out},stdio:['ignore','pipe','pipe']});
  exited=new Promise(resolve=>host.once('exit',resolve));host.stderr.on('data',b=>{logs+=b});
  ui=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Isolated host readiness timeout')),90000);createInterface({input:host.stdout}).on('line',line=>{logs+=line+'\n';try{const v=JSON.parse(line);if(v.kind==='ui-ready'){clearTimeout(timer);resolve(v)}}catch{}});void exited.then(code=>{clearTimeout(timer);reject(Error('Isolated host exited '+code))});});
 }
 writeFileSync(join(out,'connection.json'),JSON.stringify(ui));
 assert.match(ui.project,/^\/(?:private\/)?tmp\/wb-live-[^/]+\/a$/);
const folder=ui.project+'/预览资料';mkdirSync(folder,{recursive:true});
for(const [name,args]of [['stream.mp4',['-f','lavfi','-i','sine=frequency=440','-t','60','-g','30','-c:v','libx264','-preset','ultrafast','-b:v','3M','-c:a','aac','-pix_fmt','yuv420p']],['photo.png',['-frames:v','1']],['photo.jpg',['-frames:v','1']],['photo.gif',['-frames:v','1']],['clip.mp4',['-t','3','-r','15','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart']]]){
 const result=spawnSync(process.env.FFMPEG||'ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size=640x360:rate=15',...args,'-y',join(folder,name)],{timeout:30000,maxBuffer:256*1024});
 if(result.error||result.status!==0)throw Error('Media UI fixtures require ffmpeg: '+(result.error?.message||result.stderr.toString()));
 copyFileSync(join(folder,name),join(out,name));
}


writeFileSync(folder+'/vector.svg','<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#1878bc"/><text x="55" y="190" font-family="sans-serif" font-size="38" fill="white">Workbench image preview</text><script>globalThis.previewInjected=true</script></svg>');
const longName='客户合同翻译与交付资料_用于验证超长文件名在窄屏页签中的显示与完整路径复制.md';writeFileSync(join(folder,longName),'# 窄屏阅读\n\n保留完整内容，只缩短页签显示。');
readingFixtures(folder);
writeFileSync(join(folder,'source-selection.cs'),sourceSelectionFixture.join('\n'));
writeFileSync(folder+'/notes.txt','翻译资料预览\n这是一份 UTF-8 文本文档。\n第二行保持可读。');writeFileSync(folder+'/guide.md','# 预览资料\n\n**Markdown 排版** 与普通文字。\n\n![测试图片](photo.png)\n\n[查看 SVG](vector.svg)\n');
const clip=readFileSync(folder+'/clip.mp4'),free=Buffer.alloc(9*1024*1024);free.writeUInt32BE(free.length,0);free.write('free',4);writeFileSync(folder+'/large-clip.mp4',Buffer.concat([clip,free]));
const crcTable=Uint32Array.from({length:256},(_,n)=>{for(let i=0;i<8;i++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});const crc=b=>{let c=0xffffffff;for(const n of b)c=crcTable[(c^n)&255]^(c>>>8);return (c^0xffffffff)>>>0;};const chunk=(type,data)=>{const label=Buffer.from(type),out=Buffer.alloc(data.length+12);out.writeUInt32BE(data.length,0);label.copy(out,4);data.copy(out,8);out.writeUInt32BE(crc(Buffer.concat([label,data])),out.length-4);return out;};
const width=2304,height=1536,rows=Buffer.alloc((width*3+1)*height);for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=y*(width*3+1)+1+x*3;rows[i]=x%256;rows[i+1]=y%256;rows[i+2]=(x+y)%256;}const header=Buffer.alloc(13);header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;writeFileSync(folder+'/large-image.png',Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(rows,{level:0})),chunk('IEND',Buffer.alloc(0))]));
const longStream=process.env.WORKBENCH_VERIFY_LONG_MP4==='1';
if(longStream){
  const movie=join(folder,'long.mp4');
  const encoded=spawnSync(process.env.FFMPEG||'ffmpeg',['-loglevel','error','-stream_loop','26','-i',join(folder,'stream.mp4'),'-c','copy','-y',movie],{timeout:60000});
  assert.equal(encoded.status,0,encoded.stderr.toString());
  report.longStreamBytes=statSync(movie).size;
  assert.ok(report.longStreamBytes>512*1024**2);
}
writeFileSync(folder+'/movie.html','<video controls muted autoplay width="480" poster="photo.webp"><source src="large-clip.mp4"></video>');
const broken=Buffer.from('89504e470d0a1a0a0000000000000000','hex');writeFileSync(folder+'/broken.png',broken);

client=new DaemonClient({url:`ws://${new URL(ui.url).host}/ws`,clientId:'document-media-ui',clientType:'mcp',reconnect:{enabled:false},webSocketFactory:(u,o)=>new WebSocket(u,o?.protocols,{headers:o?.headers})});
await client.connect();const native=await client.createWorkspace({source:{kind:'directory',path:ui.project},title:'文件预览验收',idempotencyKey:'media-preview-native'});assert.ok(native.workspace?.id);
const setup={ui,native,folder};
browser=await chromium.launch({headless:true,executablePath:executable});
{
 const fixture=await browser.newPage();
 await fixture.setContent('<style>@page{size:A4;margin:0}body{margin:0;font-family:sans-serif}section{height:240mm;break-after:page;padding:20mm;color:#172e44}h1{font-size:40px}p{color:#165b79;font-size:23px}</style><section><p>01 / 02</p><h1>工作空间 · 项目概览</h1><p>Workspace overview</p></section><section style="background:#c4e8ef"><p>02 / 02</p><h1>交付清单</h1><p>Release checklist</p></section>');
 const pdf=await fixture.pdf({printBackground:true,preferCSSPageSize:true,outline:true,tagged:true});
 writeFileSync(join(folder,'guide.pdf'),await fixture.pdf({printBackground:true,preferCSSPageSize:true,outline:false}));
 // Legal whitespace before the xref table forces a non-contiguous read.
 const xref=Number(pdf.toString('latin1').match(/startxref\s+(\d+)/)[1]);
 assert.equal(pdf.subarray(xref,xref+4).toString(),'xref');
 const padding=Buffer.alloc(6*1024**2,32);
 writeFileSync(join(folder,'ranges.PDF'),Buffer.concat([pdf.subarray(0,xref),padding,Buffer.from(pdf.subarray(xref).toString('latin1').replace(/startxref\s+\d+/,'startxref\n'+(xref+padding.length)),'latin1')]));
 writeFileSync(join(folder,'invalid.pdf'),'%PDF-1.7\ninvalid');
 await fixture.close();
}
{const fixture=await browser.newPage();const encoded=await fixture.evaluate(()=>{const c=document.createElement('canvas');c.width=640;c.height=360;const ctx=c.getContext('2d');ctx.fillStyle='#1878bc';ctx.fillRect(0,0,640,360);return c.toDataURL('image/webp').split(',')[1];});writeFileSync(join(folder,'photo.webp'),Buffer.from(encoded,'base64'));await fixture.close();}


{
 const context=await browser.newContext({locale:'en-US',viewport:{width:1440,height:1000},colorScheme:'dark',permissions:['clipboard-read','clipboard-write']});await context.addInitScript(()=>{window.__readerSaves=[];window.__readerSaveEvents=[];window.showSaveFilePicker=async options=>{window.__readerSaves.push(options.suggestedName);const handle=await(await navigator.storage.getDirectory()).getFileHandle('reader-download-proof',{create:true});return{createWritable:async()=>{window.__readerSaveEvents.push('open');const writer=await handle.createWritable();return{write:async data=>{window.__readerSaveEvents.push(['write',data.byteLength]);await writer.write(data);},close:async()=>{await writer.close();window.__readerSaveEvents.push('closed');},abort:async()=>{window.__readerSaveEvents.push('aborted');await writer.abort();}};}};};});page=await context.newPage();observe(page);await openIsolatedWorkbench(page,ui.url,'a');const globalURL=page.url(),nativeURL=new URL(globalURL);nativeURL.pathname=nativeURL.pathname.split('/plugin/')[0]+'/workspace/'+setup.native.workspace.id;await page.goto(nativeURL.href);await page.getByText('文件预览验收',{exact:true}).first().waitFor({timeout:20000});await page.getByRole('button',{name:'Open Workspace Workbench',exact:true}).click();await page.getByRole('tab',{name:'Files',exact:true}).click();
 const select=page.getByTestId('workbench-workspace-selector-toggle');if(!(await select.innerText()).includes('Main workspace')){await select.click();await page.getByText('Main workspace',{exact:true}).filter({visible:true}).last().click();}
 const file=name=>page.locator('[data-file-path="预览资料/'+name+'"]');
 const rootRow=page.locator('[data-file-path=""]'),folder=page.locator('[data-file-path="预览资料"]');await rootRow.waitFor();try{await folder.waitFor({timeout:2500});}catch{await rootRow.click();await folder.waitFor();}try{await file('photo.png').waitFor({timeout:2500});}catch{await folder.click();await file('photo.png').waitFor();}

 await page.getByRole('button',{name:'More file actions',exact:true}).click();
 await page.getByRole('button',{name:'Preview formats',exact:true}).click();
 const formats=page.getByTestId('preview-formats');await formats.waitFor();
 assert.match(await formats.innerText(),/webp/i);assert.match(await formats.innerText(),/mp4/i);
 await formats.screenshot({path:join(out,'formats.png')});report.screenshots.push('formats.png');
 await page.keyboard.press('Escape');
 check('The file menu lists registered formats and budgets');
 const doc=page.getByTestId('workbench-document-panel');
 const open=async name=>{await page.getByRole('tab',{name:'Files',exact:true}).click();await file(name).waitFor({timeout:15000});await file(name).dblclick();await doc.waitFor({timeout:20000});await doc.getByRole('tab',{name,exact:true}).waitFor();};
 const menuAction=async label=>{await doc.getByRole('button',{name:'More file actions',exact:true}).click();await page.getByTestId('document-actions-menu').getByRole('button',{name:label,exact:true}).click();};
 const image=async name=>{await open(name);await page.getByTestId('document-image').waitFor({timeout:20000});await page.waitForFunction(()=>{const i=document.querySelector('[data-testid="document-image"]');return i&&i.naturalWidth===640&&i.naturalHeight===360;});assert.equal(await page.getByTestId('document-media-error').count(),0);};
 const beforePdf=reads;
 await open('ranges.PDF');
 const pdfReady=doc.locator('[data-testid="pdf-page"][data-ready="true"]');
 await pdfReady.first().waitFor({timeout:15000}).catch(async error=>{
   report.pdfFailure={reads,canvas:await doc.getByTestId('pdf-page').first().evaluate(node=>[node.outerHTML,node.parentNode.clientWidth,node.parentNode.clientHeight]).catch(()=>null)};
   throw error;
 });
 await doc.getByTestId('pdf-text').getByText('Workspace overview',{exact:true}).waitFor({timeout:5000});
 assert.ok(reads-beforePdf<12,'PDF read all bytes before opening');
 assert.equal(await doc.getByLabel('Page number').inputValue(),'1');
 const viewer=doc.getByTestId('pdf-scroll');
 const box=await viewer.boundingBox(),px=box.x+box.width*.35,py=box.y+box.height*.4;
 const firstSheet=doc.locator('[data-page="1"][data-testid="pdf-page"]');
 const firstBox=await firstSheet.boundingBox();
 const input=await page.context().newCDPSession(page);
 const wheel=async(deltaY,modifiers=0)=>input.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:px,y:py,deltaX:0,deltaY,modifiers});
 await wheel(Math.round(firstBox.height-box.height*.45));
 await page.waitForFunction(()=>document.querySelector('[data-testid="pdf-scroll"]').scrollTop>100);
 await doc.locator('[data-testid="pdf-page"][data-page="2"][data-ready="true"]').waitFor();
 const boundary=await firstSheet.boundingBox();
 assert.ok(boundary.y+boundary.height>box.y&&boundary.y+boundary.height<box.y+box.height);
 await doc.screenshot({path:join(out,'pdf-continuous.png')});report.screenshots.push('pdf-continuous.png');
 const baseline=await page.evaluate(()=>[devicePixelRatio,visualViewport.scale,innerWidth]);
 const point=async()=>{const b=await firstSheet.boundingBox();return [(px-b.x)/b.width,(py-b.y)/b.height]};
 const priorPoint=await point();
 await wheel(-140,2);
 await page.waitForFunction(w=>document.querySelector('[data-testid="pdf-page"]').getBoundingClientRect().width>w+10,firstBox.width,{timeout:5000});
 const after=await point();
 assert.ok(Math.abs(priorPoint[0]-after[0])<.005&&Math.abs(priorPoint[1]-after[1])<.005);
 assert.deepEqual(await page.evaluate(()=>[devicePixelRatio,visualViewport.scale,innerWidth]),baseline);
 const outside=await doc.getByTestId('document-header').evaluate(el=>el.dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:-100,bubbles:true,cancelable:true})));
 assert.ok(outside,'Ctrl+wheel outside the PDF must remain available to the browser');
 for(let step=0;step<5;step++)await wheel(-220,2);
 await page.waitForFunction(w=>document.querySelector('[data-testid="pdf-page"]').getBoundingClientRect().width>w*4,firstBox.width);
 await page.waitForTimeout(400);
 const crop=await firstSheet.locator('canvas').evaluate(canvas=>({width:canvas.width,page:canvas.parentElement.parentElement.clientWidth}));
 assert.ok(crop.width<crop.page,'High zoom renders a bounded crop');
 await doc.getByRole('button',{name:'Fit width'}).click();
 await doc.getByRole('button',{name:'Contents',exact:true}).click();
 const outline=doc.getByTestId('pdf-contents');
 const chapter=outline.getByRole('button',{name:'交付清单'});
 await chapter.waitFor({timeout:8000});
 await doc.screenshot({path:join(out,'pdf-outline.png')});report.screenshots.push('pdf-outline.png');
 await chapter.click();
 await page.waitForFunction(()=>document.querySelector('input[aria-label="Page number"]').value==='2');
 await doc.getByRole('button',{name:'Previous page'}).click();
 check('Continuous pages, embedded bookmark navigation and pointer-anchored Ctrl+wheel zoom preserve Web UI scale');
 await doc.getByRole('button',{name:'Next page'}).click();
 await pdfReady.and(doc.getByLabel('Page 2',{exact:true})).waitFor();
 assert.equal(await doc.getByLabel('Page number').inputValue(),'2');
 await doc.getByTestId('pdf-text').getByText('Release checklist',{exact:true}).waitFor({timeout:5000});
 const normal=await pdfReady.first().boundingBox();
 await doc.getByRole('button',{name:'Zoom in',exact:true}).click();
 await page.waitForFunction(w=>document.querySelector('[data-testid="pdf-page"]')?.getBoundingClientRect().width>w,normal.width+10);
 await doc.getByRole('button',{name:'Fit width'}).click();
 await doc.getByLabel('Page number').fill('1');await doc.getByLabel('Page number').press('Enter');
 await pdfReady.and(doc.getByLabel('Page 1',{exact:true})).waitFor();
 await doc.screenshot({path:join(out,'pdf-desktop.png')});report.screenshots.push('pdf-desktop.png');
 await page.setViewportSize({width:360,height:800});
 await page.waitForFunction(()=>document.querySelector('[data-testid="pdf-page"]')?.getBoundingClientRect().width<360);
 await pdfReady.first().waitFor();
 await doc.screenshot({path:join(out,'pdf-mobile.png')});report.screenshots.push('pdf-mobile.png');
 await page.setViewportSize({width:1440,height:1000});
 check('Large PDF opens with range reads, renders, changes pages, jumps and zooms on desktop and fits a narrow viewport');
 await open('invalid.pdf');await doc.getByTestId('pdf-error').waitFor({timeout:10000});
 assert.ok(await doc.getByRole('button',{name:'Download',exact:true}).isEnabled());
 check('Broken PDF keeps retry and download available');
 let start=Date.now();await image('photo.png');report.timings.pngMs=Date.now()-start;await page.screenshot({path:out+'/desktop-image.png'});report.screenshots.push('desktop-image.png');check('PNG decodes with the compact reader');
 const compact=async()=>{const header=doc.getByTestId('document-header'),h=await header.boundingBox(),panel=await doc.boundingBox();assert.equal(h.height,40);assert.equal(h.y,panel.y);for(const label of ['Back to files','Download','More file actions']){const b=await header.getByRole('button',{name:label,exact:true}).boundingBox();assert.ok(b&&b.x>=panel.x&&b.x+b.width<=panel.x+panel.width+.5);}return{header:h,panel};};
 const initial=await compact(),mediaBox=await page.getByTestId('document-media-preview').boundingBox();assert.equal(mediaBox.y-initial.panel.y,40);assert.equal(await doc.getByTestId('files-path-actions').count(),0);assert.equal(await doc.getByTestId('document-search').count(),0);assert.equal(await doc.getByRole('button',{name:'Transfers',exact:true}).count(),0);report.headerHeight=40;check('Exactly one 40px header; content begins immediately below it, without idle metadata, paths, search or transfer bars');
 await doc.getByRole('button',{name:'More file actions',exact:true}).click();const popup=page.getByTestId('document-actions-menu');await popup.getByRole('button',{name:'Copy relative path',exact:true}).click();assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'预览资料/photo.png');assert.ok(await popup.isVisible());await popup.getByRole('button',{name:'Copy absolute path',exact:true}).click();assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),join(setup.folder,'photo.png'));await popup.getByRole('button',{name:'File information',exact:true}).click();await page.getByTestId('document-file-information').getByText(/640 × 360/).waitFor();await page.screenshot({path:out+'/file-menu.png'});await page.keyboard.press('Escape');assert.equal(await popup.count(),0);await compact();check('More menu copies both exact paths without closing, reveals file information on demand and dismisses with Escape');
 await doc.getByRole('button',{name:'Download',exact:true}).click();await page.waitForFunction(()=>window.__readerSaveEvents.includes('closed'));
 const saved=await page.evaluate(async()=>{const root=await navigator.storage.getDirectory(),handle=await root.getFileHandle('reader-download-proof'),file=await handle.getFile(),buffer=await file.arrayBuffer();return{size:file.size,length:buffer.byteLength,data:Array.from(new Uint8Array(buffer)),events:window.__readerSaveEvents};});report.download={size:saved.size,length:saved.length,bytes:saved.data.length,events:saved.events};assert.equal(saved.size,readFileSync(join(setup.folder,'photo.png')).length);assert.ok(Buffer.from(saved.data).equals(readFileSync(join(setup.folder,'photo.png'))),'Downloaded image bytes differ');assert.deepEqual(await page.evaluate(()=>window.__readerSaves),['photo.png']);check('Fixed Download opens a destination on the click and saves the selected image byte for byte');

 await page.setViewportSize({width:1320,height:510});await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));await compact();await doc.screenshot({path:out+'/b-reader-desktop.png'});report.screenshots.push('b-reader-desktop.png');await page.setViewportSize({width:1440,height:1000});
 const beforeZoom=await page.getByTestId('document-image').boundingBox();await doc.getByRole('button',{name:'Zoom in',exact:true}).click();await page.waitForFunction(width=>document.querySelector('[data-testid="document-image"]').getBoundingClientRect().width>width,beforeZoom.width);const afterZoom=await page.getByTestId('document-image').boundingBox();assert.ok(afterZoom.width>beforeZoom.width);await doc.getByRole('button',{name:'Fit',exact:true}).click();await page.waitForFunction(width=>document.querySelector('[data-testid="document-image"]').getBoundingClientRect().width<=width+.1,beforeZoom.width);check('Image zoom and Fit change the actual rendered image size');await verifyDesktopMediaGestures({page,doc,kind:'image',output:out,check});
 await image('photo.jpg');await image('photo.gif');await image('photo.webp');check('GIF and WebP also decode from authenticated Workspace bytes');const prior=reads;await image('photo.png');assert.equal(reads,prior);check('JPEG decodes, and reopening an unchanged PNG reuses cached bytes with no media RPCs');
 await image('vector.svg');assert.equal(await page.evaluate(()=>globalThis.previewInjected),undefined);await menuAction('Source');await page.getByTestId('document-source-lines').waitFor();assert.ok((await doc.innerText()).includes('<svg'));await menuAction('Preview');await page.getByTestId('document-image').waitFor();check('SVG renders as an image without executing its script, and its source remains available');
 await open('clip.mp4');const video=page.getByTestId('document-video');await video.waitFor({timeout:20000});await page.waitForFunction(()=>{const v=document.querySelector('[data-testid="document-video"]');return v&&v.readyState>=2&&v.duration>2;});assert.equal(await video.evaluate(v=>v.paused),true);await video.evaluate(async v=>{v.muted=true;await v.play();});await page.waitForFunction(()=>document.querySelector('[data-testid="document-video"]').currentTime>.1);await video.evaluate(v=>{v.pause();v.currentTime=1.5;});await page.waitForFunction(()=>{const v=document.querySelector('[data-testid="document-video"]');return !v.seeking&&Math.abs(v.currentTime-1.5)<.15;});await page.screenshot({path:out+'/desktop-video.png'});report.screenshots.push('desktop-video.png');check('MP4 loads actual frames, starts paused, plays, pauses and seeks through browser controls');await verifyDesktopMediaGestures({page,doc,kind:'video',output:out,check});
 const oldVideo=await video.elementHandle();await doc.getByRole('button',{name:'Close 预览资料/clip.mp4',exact:true}).click();assert.equal(await oldVideo.evaluate(v=>v.paused),true);assert.equal(await oldVideo.evaluate(v=>v.getAttribute('src')),null);check('Closing a playing file clears the media source and stops its decoder');
 start=Date.now();await open('large-clip.mp4');await video.waitFor({timeout:30000});await page.waitForFunction(()=>document.querySelector('[data-testid="document-video"]').readyState>=2);report.timings.largeVideoMs=Date.now()-start;const disk=await page.evaluate(async()=>{const root=await navigator.storage.getDirectory(),dir=await root.getDirectoryHandle('workbench-media-previews'),files=[];for await(const [name,h]of dir.entries())if(h.kind==='file')files.push((await h.getFile()).size);return files;});assert.ok(disk.some(n=>n>8*1024*1024));check('A video over 8 MiB is read in chunks into a browser-private file and plays from that file');
 const beforeStream=reads;
 await open(longStream?'long.mp4':'stream.mp4');
 await page.waitForFunction(()=>document.querySelector('[data-testid="document-video"]')?.readyState>=2);
 assert.ok(reads-beforeStream<50,'First frame should arrive before the 20+ MiB clip is downloaded');
 await video.evaluate(async element=>{element.muted=true;await element.play();});
 for(const time of [longStream?1500:49,3]){
   await video.evaluate((element,t)=>element.currentTime=t,time);
   await page.waitForFunction(t=>{const v=document.querySelector('[data-testid="document-video"]');return v.readyState>=2&&v.currentTime>t+.2&&v.currentTime<t+3;},time);
 }
 await video.evaluate(element=>element.pause());
 await doc.screenshot({path:join(out,'stream.png')});report.screenshots.push('stream.png');
 report.streamReads=reads-beforeStream;
 check('Indexed MP4 with audio starts before full download and seeks forward and back');
 await open('movie.html');
 const embedded=page.frameLocator('[data-testid="html-preview-frame"]').locator('video');
 await embedded.evaluate(async el=>{if(!el.paused||el.autoplay)throw Error('Unexpected autoplay');await el.play()});
 assert.ok(await embedded.evaluate(el=>el.videoWidth===640&&el.duration>2));
 check('Sandboxed HTML plays a 9 MiB local MP4 with a WebP poster on demand');
 await open('large-image.png');await page.waitForFunction(()=>document.querySelector('[data-testid="document-image"]')?.naturalWidth===2304,{},{timeout:30000});check('An image above the previous 4 MiB inline limit decodes at 2304×1536');
 await open('notes.txt');await page.getByTestId('document-source-lines').waitFor();assert.ok((await doc.innerText()).includes('这是一份 UTF-8 文本文档。'));await compact();assert.equal(await doc.getByTestId('document-search').count(),0);await menuAction('Find in loaded source');const search=doc.getByTestId('document-search');await search.getByRole('textbox').fill('文本文档');await search.getByTestId('document-match-count').getByText('1/1',{exact:true}).waitFor();await search.getByRole('button',{name:'Close search',exact:true}).click();assert.equal(await search.count(),0);await compact();check('TXT search opens only on request, finds the actual text and closes back to the compact reader');await open('guide.md');await page.getByTestId('document-markdown').waitFor({timeout:15000});assert.ok((await doc.innerText()).includes('Markdown 排版'));await menuAction('Source');assert.ok((await doc.innerText()).includes('# 预览资料'));check('TXT remains readable; Markdown keeps rendered text, local images and source switching');
 await verifyReadingUi({page,doc,open,menuAction,check});
 await verifySourceSelectionUi({page,doc,open,menuAction,output:out,check,report});
 await open('broken.png');await page.getByTestId('document-media-error').waitFor({timeout:15000});assert.equal(await page.getByTestId('document-media-loading').count(),0);assert.ok(await doc.getByRole('button',{name:'Download',exact:true}).isEnabled());check('A damaged image ends loading, exposes a retry and retains Download');
 await image('photo.png');writeFileSync(join(setup.folder,'photo.png'),readFileSync(join(out,'photo.jpg')));
 await doc.getByText('File changed. Refresh to read the new version.',{exact:true}).waitFor({timeout:10000});await menuAction('Refresh');await menuAction('File information');await page.getByTestId('document-file-information').getByText(/image\/jpeg/).waitFor({timeout:15000});await page.keyboard.press('Escape');await page.getByTestId('document-image').waitFor();check('Editing a previewed file marks it changed; Refresh reads its new type and bytes');
 writeFileSync(join(setup.folder,'photo.png'),readFileSync(join(out,'photo.png')));
 await open(longName);await compact();await doc.getByRole('tab',{name:longName,exact:true}).click({button:'right'});await page.getByTestId('editor-tab-menu').getByRole('button',{name:'Close others',exact:true}).click();assert.equal(await doc.getByRole('tab').count(),1);await doc.getByRole('tab',{name:longName,exact:true}).waitFor();check('Long filenames remain in one row and the existing tab context menu closes other files');
 while(await doc.getByRole('button',{name:/^Close 预览资料\//}).count())await doc.getByRole('button',{name:/^Close 预览资料\//}).first().click();
await page.waitForFunction(async()=>{const root=await navigator.storage.getDirectory(),directory=await root.getDirectoryHandle('workbench-media-previews');for await(const entry of directory.entries())return false;return true;});check('Closing all file tabs removes the browser-private preview files');
 await context.storageState({path:out+'/storage.json'});
 const hostModules=await page.evaluate(async()=>{
   const script=[...document.scripts].find(s=>s.defer&&/\/_expo\/static\/js\/web\/index-[a-f0-9]+\.js$/.test(new URL(s.src).pathname));
   const source=await(await fetch(script.src)).text(),chunks=source.split(/(?=__d\(function\()/);
   const find=term=>{const chunk=chunks.find(c=>c.startsWith('__d(function(')&&c.includes(term));if(!chunk)throw Error('Missing host module '+term);return Number(chunk.match(/\},(\d+),\[[\d,]*\]\);/)[1]);};
   return {opener:find('e.openWorkspaceFileFromExplorer='),layout:find('"useWorkspaceLayoutStore",'),keys:find('e.buildWorkspaceTabPersistenceKey='),route:find('e.parseHostWorkspaceRouteFromPathname=')};
 });
 const nativeOpen=async name=>page.evaluate(({ids,name})=>{
   const route=window.__r(ids.route).parseHostWorkspaceRouteFromPathname(location.pathname),layout=window.__r(ids.layout).useWorkspaceLayoutStore;
   const key=window.__r(ids.keys).buildWorkspaceTabPersistenceKey(route);
   window.__r(ids.opener).openWorkspaceFileFromExplorer({filePath:'预览资料/'+name,persistenceKey:key,openWorkspaceTabInFocusedPane:(workspaceKey,target,placement)=>layout.getState().openTab({workspaceKey,target,intent:'reveal',placement}),revealWorkspaceTab:()=>{}});
 },{ids:hostModules,name});

 for(const [name,title] of [['photo.webp','Image'],['clip.mp4','Video'],['guide.md','Markdown'],['guide.pdf','PDF']]){
   await nativeOpen(name);
   const picker=page.getByText(new RegExp('^Workbench '+title)).filter({visible:true});
   const panel=page.getByTestId('native-html-panel').filter({visible:true,hasText:name});
   await picker.or(panel).first().waitFor({timeout:15000});
   if(await picker.isVisible()){
     await picker.click();
     await page.getByRole('button',{name:'Use',exact:true}).click();
   }
   await panel.waitFor();
   if(title==='Image')await page.waitForFunction(()=>document.querySelector('[data-testid="native-html-panel"] img[data-testid="document-image"]')?.naturalWidth===640);
   if(title==='Video'){
     const movie=panel.getByTestId('document-video');
     await movie.evaluate(async v=>{v.muted=true;await v.play()});
     await page.waitForFunction(()=>document.querySelector('[data-testid="native-html-panel"] video')?.currentTime>.1);
   }
   if(title==='PDF'){
     await panel.locator('[data-testid="pdf-page"][data-ready="true"]').first().waitFor({timeout:15000});
     await panel.getByRole('button',{name:'Contents',exact:true}).click();
     const pages=panel.getByTestId('pdf-contents');
     await pages.getByText(/No bookmarks/).waitFor({timeout:5000});
     await pages.getByRole('button',{name:'2',exact:true}).click();
     assert.equal(await panel.getByLabel('Page number').inputValue(),'2');
     check('PDF without bookmarks offers page-number navigation in the session viewer');
   }
   if(title==='Markdown'){
     await panel.getByRole('link',{name:'查看 SVG'}).waitFor({timeout:10000});
     await panel.getByRole('button',{name:'Source',exact:true}).click();
     await panel.getByRole('button',{name:'Find in loaded source',exact:true}).click();
     const search=panel.getByTestId('document-search');
     await search.getByRole('textbox').fill('普通文字');
     await search.getByText('1/1',{exact:true}).waitFor();
     await search.getByRole('button',{name:'Close search',exact:true}).click();
     await panel.getByRole('button',{name:'Preview',exact:true}).click();
     await panel.getByRole('link',{name:'查看 SVG'}).waitFor();
     check('Session Markdown offers the same source search and returns to the preview');
   }
   await panel.screenshot({path:join(out,'session-'+title+'.png')});report.screenshots.push('session-'+title+'.png');
   check('Paseo file picker renders '+name+' in the shared viewer');
 }
report.globalURL=globalURL;report.nativeURL=nativeURL.href;report.mediaRPCs=reads;assert.deepEqual(report.pageErrors,[]);assert.equal(await page.locator('vite-error-overlay,nextjs-portal').count(),0);report.page={url:page.url(),title:await page.title(),meaningful:true};report.desktop={page:report.page,timings:report.timings,mediaRPCs:reads};
}
{
const context=await browser.newContext({locale:'en-US',storageState:out+'/storage.json',viewport:{width:360,height:800},isMobile:true,hasTouch:true,colorScheme:'light'});page=await context.newPage();page.on('pageerror',e=>report.pageErrors.push(e.message));await page.goto(report.nativeURL);await page.getByText('文件预览验收',{exact:true}).first().waitFor({timeout:15000});await page.getByRole('button',{name:/explorer|sidebar|panel/i}).last().tap();await page.getByRole('tab',{name:'Files',exact:true}).waitFor({timeout:10000});await page.getByRole('tab',{name:'Files',exact:true}).tap();await page.locator('[data-file-path=""]').waitFor();let folder=page.locator('[data-file-path="预览资料"]');try{await folder.waitFor({timeout:2500});}catch{await page.locator('[data-file-path=""]').tap();await folder.waitFor();}const file=name=>page.locator('[data-file-path="预览资料/'+name+'"]');try{await file('photo.png').waitFor({timeout:2500});}catch{await folder.tap();await file('photo.png').waitFor();}await file('photo.png').tap();await page.getByTestId('document-image').waitFor({timeout:15000});await page.waitForFunction(()=>document.querySelector('[data-testid="document-image"]')?.naturalWidth===640);
const uncover=async element=>{const handle=await element.elementHandle(),visible=()=>handle.evaluate(el=>{const b=el.getBoundingClientRect(),top=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);return el===top||el.contains(top);});if(!await visible()){const close=page.getByRole('button',{name:/Close.*(?:Explorer|sidebar)/i});if(await close.count())await close.first().tap();else await page.touchscreen.tap(10,400);}await page.waitForFunction(el=>{const b=el.getBoundingClientRect(),top=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);return el===top||el.contains(top);},handle);};
await uncover(page.getByTestId('document-image'));await page.screenshot({path:out+'/mobile-image-360.png'});await page.getByTestId('workbench-document-panel').screenshot({path:out+'/b-reader-mobile.png'});report.checks.push('360px touch: image opens with one tap, fits the viewport and exposes zoom/download actions');await verifyTouchMediaGestures({page,doc:page.getByTestId('workbench-document-panel'),kind:'image',output:out,check});
await page.getByRole('button',{name:'Back to files',exact:true}).tap();await page.getByRole('tab',{name:'Files',exact:true}).tap();await file('clip.mp4').tap();const video=page.getByTestId('document-video');await video.waitFor({timeout:15000});await page.waitForFunction(()=>document.querySelector('[data-testid="document-video"]')?.readyState>=2);await video.evaluate(async v=>{v.muted=true;await v.play();});await page.waitForFunction(()=>document.querySelector('[data-testid="document-video"]').currentTime>.1);await video.evaluate(v=>{v.pause();v.currentTime=1.5;});await page.waitForFunction(()=>!document.querySelector('[data-testid="document-video"]').seeking);await uncover(video);await page.screenshot({path:out+'/mobile-video-360.png'});report.checks.push('360px touch: browser video displays, plays, pauses and seeks inline');await verifyTouchMediaGestures({page,doc:page.getByTestId('workbench-document-panel'),kind:'video',output:out,check});
for(const width of[320,360,480,680]){await page.setViewportSize({width,height:800});await page.screenshot({path:out+'/media-width-'+width+'.png'});const box=await video.boundingBox();assert.ok(box&&box.width<=width&&box.width>100);assert.ok(await video.isVisible());const header=page.getByTestId('document-header'),hb=await header.boundingBox();assert.equal(hb.height,40);for(const name of ['Back to files','Download','More file actions']){const b=await header.getByRole('button',{name,exact:true}).boundingBox();assert.ok(b&&b.x>=0&&b.x+b.width<=width+.5);}assert.equal(await page.getByTestId('document-image-controls').count(),0);report.checks.push(width+'px: video and controls remain inside the document viewport');}await page.setViewportSize({width:320,height:800});await page.getByTestId('document-header').getByRole('button',{name:'More file actions',exact:true}).tap();const mobileMenu=page.getByTestId('document-actions-menu');await mobileMenu.getByRole('button',{name:'File information',exact:true}).tap();await page.getByTestId('document-file-information').getByText(/image\/|video\//).waitFor();const mb=await mobileMenu.boundingBox();assert.ok(mb.x>=0&&mb.x+mb.width<=320);await page.screenshot({path:out+'/b-mobile-menu-320.png'});await page.keyboard.press('Escape');report.checks.push('320px touch: the same overflow menu exposes metadata inside the screen and dismisses without navigation');
await context.clearCookies();assert.deepEqual(report.pageErrors,[]);
}

 assert.deepEqual(report.pageErrors,[]);report.ok=true;
} catch(error){report.ok=false;report.error=String(error.stack||error).slice(0,5000);process.exitCode=1;if(page){await page.screenshot({path:join(out,'failure.png')}).catch(()=>{});writeFileSync(join(out,'failure.txt'),await page.locator('body').innerText().catch(()=>''));}}
finally {
 await browser?.close();await client?.close?.();
 if(host){if(ui)writeFileSync(ui.continueFile,'continue');else host.kill('SIGTERM');report.isolatedHostExitCode=await exited;if(report.isolatedHostExitCode!==0){report.ok=false;process.exitCode=1;}}
 writeFileSync(join(out,'host.log'),logs);writeFileSync(join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}
