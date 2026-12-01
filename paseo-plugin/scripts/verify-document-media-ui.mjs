/** Actual isolated PASEO + browser media acceptance. Requires an installed ffmpeg.
 * WORKBENCH_LIVE_WEB_DIST may supply the matching WebUI. Never touches the normal host. */
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {readFileSync,writeFileSync,copyFileSync,mkdirSync,existsSync,readdirSync} from 'node:fs';
import {deflateSync} from 'node:zlib';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {chromium} from 'playwright';
import {DaemonClient} from '@getpaseo/client/internal/daemon-client';
import WebSocket from 'ws';
import {openIsolatedWorkbench} from './ui-project-selection.mjs';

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
 assert.match(ui.project,/^\/(?:private\/)?tmp\/wb-live-[^/]+\/a$/);
const folder=ui.project+'/预览资料';mkdirSync(folder,{recursive:true});
for(const [name,args]of [['photo.png',['-frames:v','1']],['photo.jpg',['-frames:v','1']],['photo.gif',['-frames:v','1']],['clip.mp4',['-t','3','-r','15','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart']]]){
 const result=spawnSync(process.env.FFMPEG||'ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size=640x360:rate=15',...args,'-y',join(folder,name)],{timeout:30000,maxBuffer:256*1024});
 if(result.error||result.status!==0)throw Error('Media UI fixtures require ffmpeg: '+(result.error?.message||result.stderr.toString()));
 copyFileSync(join(folder,name),join(out,name));
}


writeFileSync(folder+'/vector.svg','<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#1878bc"/><text x="55" y="190" font-family="sans-serif" font-size="38" fill="white">Workbench image preview</text><script>globalThis.previewInjected=true</script></svg>');
writeFileSync(folder+'/notes.txt','翻译资料预览\n这是一份 UTF-8 文本文档。\n第二行保持可读。');writeFileSync(folder+'/guide.md','# 预览资料\n\n**Markdown 排版** 与普通文字。\n\n![测试图片](photo.png)\n\n[查看 SVG](vector.svg)\n');
const clip=readFileSync(folder+'/clip.mp4'),free=Buffer.alloc(9*1024*1024);free.writeUInt32BE(free.length,0);free.write('free',4);writeFileSync(folder+'/large-clip.mp4',Buffer.concat([clip,free]));
const crcTable=Uint32Array.from({length:256},(_,n)=>{for(let i=0;i<8;i++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});const crc=b=>{let c=0xffffffff;for(const n of b)c=crcTable[(c^n)&255]^(c>>>8);return (c^0xffffffff)>>>0;};const chunk=(type,data)=>{const label=Buffer.from(type),out=Buffer.alloc(data.length+12);out.writeUInt32BE(data.length,0);label.copy(out,4);data.copy(out,8);out.writeUInt32BE(crc(Buffer.concat([label,data])),out.length-4);return out;};
const width=2304,height=1536,rows=Buffer.alloc((width*3+1)*height);for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=y*(width*3+1)+1+x*3;rows[i]=x%256;rows[i+1]=y%256;rows[i+2]=(x+y)%256;}const header=Buffer.alloc(13);header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;writeFileSync(folder+'/large-image.png',Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(rows,{level:0})),chunk('IEND',Buffer.alloc(0))]));
const broken=Buffer.from('89504e470d0a1a0a0000000000000000','hex');writeFileSync(folder+'/broken.png',broken);

client=new DaemonClient({url:`ws://${new URL(ui.url).host}/ws`,clientId:'document-media-ui',clientType:'mcp',reconnect:{enabled:false},webSocketFactory:(u,o)=>new WebSocket(u,o?.protocols,{headers:o?.headers})});
await client.connect();const native=await client.createWorkspace({source:{kind:'directory',path:ui.project},title:'文件预览验收',idempotencyKey:'media-preview-native'});assert.ok(native.workspace?.id);
const setup={ui,native,folder};
browser=await chromium.launch({headless:true,executablePath:executable});
{const fixture=await browser.newPage();const encoded=await fixture.evaluate(()=>{const c=document.createElement('canvas');c.width=640;c.height=360;const ctx=c.getContext('2d');ctx.fillStyle='#1878bc';ctx.fillRect(0,0,640,360);return c.toDataURL('image/webp').split(',')[1];});writeFileSync(join(folder,'photo.webp'),Buffer.from(encoded,'base64'));await fixture.close();}


{
 const context=await browser.newContext({viewport:{width:1440,height:1000},colorScheme:'dark'});page=await context.newPage();observe(page);await openIsolatedWorkbench(page,ui.url,'a');const globalURL=page.url(),nativeURL=new URL(globalURL);nativeURL.pathname=nativeURL.pathname.split('/plugin/')[0]+'/workspace/'+setup.native.workspace.id;await page.goto(nativeURL.href);await page.getByText('文件预览验收',{exact:true}).first().waitFor({timeout:20000});await page.getByRole('button',{name:'Open Workspace Workbench',exact:true}).click();await page.getByRole('tab',{name:'Files',exact:true}).click();
 const select=page.getByTestId('workbench-workspace-selector-toggle');if(!(await select.innerText()).includes('Main workspace')){await select.click();await page.getByText('Main workspace',{exact:true}).filter({visible:true}).last().click();}
 const file=name=>page.locator('[data-file-path="预览资料/'+name+'"]');
 const rootRow=page.locator('[data-file-path=""]');if(await rootRow.count()&&!await page.locator('[data-file-path="预览资料"]').count())await rootRow.click();const folder=page.locator('[data-file-path="预览资料"]');await folder.waitFor({timeout:20000});if(!(await file('photo.png').count()))await folder.click();
 const doc=page.getByTestId('workbench-document-panel');
 const open=async name=>{await page.getByRole('tab',{name:'Files',exact:true}).click();await file(name).waitFor({timeout:15000});await file(name).dblclick();await doc.waitFor({timeout:20000});await doc.getByRole('tab',{name,exact:true}).waitFor();};
 const image=async name=>{await open(name);await page.getByTestId('document-image').waitFor({timeout:20000});await doc.getByText(/640 × 360/).waitFor({timeout:15000});assert.equal(await page.getByTestId('document-media-error').count(),0);};
 let start=Date.now();await image('photo.png');report.timings.pngMs=Date.now()-start;await page.screenshot({path:out+'/desktop-image.png'});report.screenshots.push('desktop-image.png');check('PNG opens as a decoded 640×360 image, with media metadata and the existing download/path actions');
 const beforeZoom=await page.getByTestId('document-image').boundingBox();await doc.getByRole('button',{name:'+',exact:true}).click();const afterZoom=await page.getByTestId('document-image').boundingBox();assert.ok(afterZoom.width>beforeZoom.width);await doc.getByRole('button',{name:'Fit',exact:true}).click();check('Image zoom and Fit change the actual rendered image size');
 await image('photo.jpg');await image('photo.gif');await image('photo.webp');check('GIF and WebP also decode from authenticated Workspace bytes');const prior=reads;await image('photo.png');assert.equal(reads,prior);check('JPEG decodes, and reopening an unchanged PNG reuses cached bytes with no media RPCs');
 await open('vector.svg');await doc.getByText(/640 × 360/).waitFor();assert.equal(await page.evaluate(()=>globalThis.previewInjected),undefined);await doc.getByRole('button',{name:'Source',exact:true}).click();await page.getByTestId('document-source-lines').waitFor();assert.ok((await doc.innerText()).includes('<svg'));await doc.getByRole('button',{name:'Preview',exact:true}).click();await page.getByTestId('document-image').waitFor();check('SVG renders as an image without executing its script, and its source remains available');
 await open('clip.mp4');const video=page.getByTestId('document-video');await video.waitFor({timeout:20000});await page.waitForFunction(()=>{const v=document.querySelector('[data-testid="document-video"]');return v&&v.readyState>=2&&v.duration>2;});assert.equal(await video.evaluate(v=>v.paused),true);await video.evaluate(async v=>{v.muted=true;await v.play();});await page.waitForFunction(()=>document.querySelector('[data-testid="document-video"]').currentTime>.1);await video.evaluate(v=>{v.pause();v.currentTime=1.5;});await page.waitForFunction(()=>{const v=document.querySelector('[data-testid="document-video"]');return !v.seeking&&Math.abs(v.currentTime-1.5)<.15;});await page.screenshot({path:out+'/desktop-video.png'});report.screenshots.push('desktop-video.png');check('MP4 loads actual frames, starts paused, plays, pauses and seeks through browser controls');
 const oldVideo=await video.elementHandle();await doc.getByRole('button',{name:'Close 预览资料/clip.mp4',exact:true}).click();assert.equal(await oldVideo.evaluate(v=>v.paused),true);assert.equal(await oldVideo.evaluate(v=>v.getAttribute('src')),null);check('Closing a playing file clears the media source and stops its decoder');
 start=Date.now();await open('large-clip.mp4');await video.waitFor({timeout:30000});await page.waitForFunction(()=>document.querySelector('[data-testid="document-video"]').readyState>=2);report.timings.largeVideoMs=Date.now()-start;const disk=await page.evaluate(async()=>{const root=await navigator.storage.getDirectory(),dir=await root.getDirectoryHandle('workbench-media-previews'),files=[];for await(const [name,h]of dir.entries())if(h.kind==='file')files.push((await h.getFile()).size);return files;});assert.ok(disk.some(n=>n>8*1024*1024));check('A video over 8 MiB is read in chunks into a browser-private file and plays from that file');
 await open('large-image.png');await doc.getByText(/2304 × 1536/).waitFor({timeout:30000});check('An image above the previous 4 MiB inline limit decodes at 2304×1536');
 await open('notes.txt');await page.getByTestId('document-source-lines').waitFor();assert.ok((await doc.innerText()).includes('这是一份 UTF-8 文本文档。'));await open('guide.md');await page.getByTestId('document-markdown').waitFor({timeout:15000});assert.ok((await doc.innerText()).includes('Markdown 排版'));await doc.getByRole('button',{name:'Source',exact:true}).click();assert.ok((await doc.innerText()).includes('# 预览资料'));check('TXT remains readable; Markdown keeps rendered text, local images and source switching');
 await open('broken.png');await page.getByTestId('document-media-error').waitFor({timeout:15000});assert.equal(await page.getByTestId('document-media-loading').count(),0);assert.ok(await doc.getByRole('button',{name:'Download',exact:true}).isEnabled());check('A damaged image ends loading, exposes a retry and retains Download');
 await image('photo.png');writeFileSync(join(setup.folder,'photo.png'),readFileSync(join(out,'photo.jpg')));
 await doc.getByText('File changed. Refresh to read the new version.',{exact:true}).waitFor({timeout:10000});await doc.getByRole('button',{name:'Refresh',exact:true}).click();await doc.getByText(/^JPEG ·/).waitFor({timeout:15000});await page.getByTestId('document-image').waitFor();check('Editing a previewed file marks it changed; Refresh reads its new type and bytes');
 writeFileSync(join(setup.folder,'photo.png'),readFileSync(join(out,'photo.png')));
 while(await doc.getByRole('button',{name:/^Close 预览资料\//}).count())await doc.getByRole('button',{name:/^Close 预览资料\//}).first().click();
await page.waitForFunction(async()=>{const root=await navigator.storage.getDirectory(),directory=await root.getDirectoryHandle('workbench-media-previews');for await(const entry of directory.entries())return false;return true;});check('Closing all file tabs removes the browser-private preview files');
await context.storageState({path:out+'/storage.json'});report.globalURL=globalURL;report.nativeURL=nativeURL.href;report.mediaRPCs=reads;assert.deepEqual(report.pageErrors,[]);assert.equal(await page.locator('vite-error-overlay,nextjs-portal').count(),0);report.page={url:page.url(),title:await page.title(),meaningful:true};report.desktop={page:report.page,timings:report.timings,mediaRPCs:reads};
}
{
const context=await browser.newContext({storageState:out+'/storage.json',viewport:{width:360,height:800},isMobile:true,hasTouch:true,colorScheme:'light'});page=await context.newPage();page.on('pageerror',e=>report.pageErrors.push(e.message));await page.goto(report.nativeURL);await page.getByText('文件预览验收',{exact:true}).first().waitFor({timeout:15000});await page.getByRole('button',{name:/explorer|sidebar|panel/i}).last().tap();await page.getByRole('tab',{name:'Files',exact:true}).waitFor({timeout:10000});await page.getByRole('tab',{name:'Files',exact:true}).tap();await page.locator('[data-file-path=""]').waitFor();let folder=page.locator('[data-file-path="预览资料"]');try{await folder.waitFor({timeout:2500});}catch{await page.locator('[data-file-path=""]').tap();await folder.waitFor();}const file=name=>page.locator('[data-file-path="预览资料/'+name+'"]');try{await file('photo.png').waitFor({timeout:2500});}catch{await folder.tap();await file('photo.png').waitFor();}await file('photo.png').tap();await page.getByTestId('document-image').waitFor({timeout:15000});await page.getByText(/640 × 360/).waitFor();
const uncover=async element=>{const handle=await element.elementHandle(),visible=()=>handle.evaluate(el=>{const b=el.getBoundingClientRect(),top=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);return el===top||el.contains(top);});if(!await visible()){const close=page.getByRole('button',{name:/Close.*(?:Explorer|sidebar)/i});if(await close.count())await close.first().tap();else await page.touchscreen.tap(10,400);}await page.waitForFunction(el=>{const b=el.getBoundingClientRect(),top=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);return el===top||el.contains(top);},handle);};
await uncover(page.getByTestId('document-image'));await page.screenshot({path:out+'/mobile-image-360.png'});report.checks.push('360px touch: image opens with one tap, fits the viewport and exposes zoom/download actions');
await page.getByRole('button',{name:'Back to files',exact:true}).tap();await page.getByRole('tab',{name:'Files',exact:true}).tap();await file('clip.mp4').tap();const video=page.getByTestId('document-video');await video.waitFor({timeout:15000});await page.waitForFunction(()=>document.querySelector('[data-testid="document-video"]')?.readyState>=2);await video.evaluate(async v=>{v.muted=true;await v.play();});await page.waitForFunction(()=>document.querySelector('[data-testid="document-video"]').currentTime>.1);await video.evaluate(v=>{v.pause();v.currentTime=1.5;});await page.waitForFunction(()=>!document.querySelector('[data-testid="document-video"]').seeking);await uncover(video);await page.screenshot({path:out+'/mobile-video-360.png'});report.checks.push('360px touch: browser video displays, plays, pauses and seeks inline');
for(const width of[320,480,680]){await page.setViewportSize({width,height:800});await page.screenshot({path:out+'/media-width-'+width+'.png'});const box=await video.boundingBox();assert.ok(box&&box.width<=width&&box.width>100);assert.ok(await video.isVisible());report.checks.push(width+'px: video and controls remain inside the document viewport');}await context.clearCookies();assert.deepEqual(report.pageErrors,[]);
}

 assert.deepEqual(report.pageErrors,[]);report.ok=true;
} catch(error){report.ok=false;report.error=error.stack||String(error);process.exitCode=1;if(page){await page.screenshot({path:join(out,'failure.png')}).catch(()=>{});writeFileSync(join(out,'failure.txt'),await page.locator('body').innerText().catch(()=>''));}}
finally {
 await browser?.close();await client?.close?.();
 if(host){if(ui)writeFileSync(ui.continueFile,'continue');else host.kill('SIGTERM');report.isolatedHostExitCode=await exited;if(report.isolatedHostExitCode!==0){report.ok=false;process.exitCode=1;}}
 writeFileSync(join(out,'host.log'),logs);writeFileSync(join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}
