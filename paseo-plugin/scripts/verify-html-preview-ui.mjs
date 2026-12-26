/** Actual plugin + isolated Paseo; Browser plugin not available, use repository Playwright. */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {realpathSync,readFileSync,writeFileSync,mkdirSync,copyFileSync,existsSync,readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {chromium} from 'playwright';
import {DaemonClient} from '@getpaseo/client/internal/daemon-client';
import WebSocket from 'ws';
import {readHtmlPreview} from '../client/html-preview-reader.ts';
import {openIsolatedWorkbench,selectGlobalWorkbenchProject} from './ui-project-selection.mjs';
import {verifyManagedHtmlPreview} from './verify-managed-html-preview.mjs';
const plugin=resolve(import.meta.dirname,'..'),out=resolve(process.env.WORKBENCH_VERIFY_OUTPUT||'/tmp/wb-html-delivery/ui');mkdirSync(out,{recursive:true});
const report={kind:'actual-isolated-paseo-html-preview',browserAvailability:'Repository Playwright connected to an actual isolated Paseo host',checks:[],screenshots:[],pageErrors:[],console:[]};
const check=text=>{report.checks.push(text);console.log(JSON.stringify({check:text}));};
let host,exited,ui,logs='',browser,client,page;
try{
 const external=join(realpathSync(out),'external');mkdirSync(external,{recursive:true});
 writeFileSync(join(external,'other.js'),'document.body.dataset.leaked="yes"');
 writeFileSync(join(external,'outside.html'),'<button onclick="this.textContent=42">External interaction</button><script src="other.js"></script>');
 host=spawn(process.execPath,[join(plugin,'scripts/verify-live.mjs')],{env:{...process.env,WORKBENCH_PREVIEW_DIRECTORIES:external,WORKBENCH_LIVE_UI:'1',WORKBENCH_VERIFY_OUTPUT:out},stdio:['ignore','pipe','pipe']});exited=new Promise(r=>host.once('exit',r));host.stderr.on('data',data=>logs+=data);
 ui=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Isolated host readiness timeout')),120000);createInterface({input:host.stdout}).on('line',line=>{logs+=line+'\n';try{const v=JSON.parse(line);if(v.kind==='ui-ready'){clearTimeout(timer);resolve(v);}}catch{}});void exited.then(code=>{clearTimeout(timer);reject(Error('Host exited '+code));});});
 writeFileSync(join(out,'connection.json'),JSON.stringify(ui));assert.match(ui.project,/^\/(?:private\/)?tmp\/wb-live-[^/]+\/a$/);
 const folder=join(ui.project,'html-preview');mkdirSync(join(folder,'css'),{recursive:true});mkdirSync(join(folder,'assets'));
 copyFileSync(process.env.WORKBENCH_HTML_TEST_FONT||'/System/Library/Fonts/Supplemental/Arial.ttf',join(folder,'assets','font.ttf'));
 writeFileSync(join(folder,'assets','logo.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="96" height="64"><rect width="96" height="64" rx="12" fill="#2463eb"/></svg>');
 writeFileSync(join(folder,'css','nested.css'),'@font-face{font-family:PreviewFixture;src:url(../assets/font.ttf)} .nested{color:rgb(9,81,133)}');
 const theme='@import "nested.css"; body{font-family:PreviewFixture,sans-serif;margin:0;background:#f3f6fc;color:#14213d}main{padding:24px;max-width:740px;margin:auto}h1{font-size:28px}.card{padding:20px;background:white;border:1px solid #d7e0ef;border-radius:14px;margin-top:18px}.badge{background:url(../assets/logo.svg) no-repeat left center;padding-left:110px;min-height:64px}button{padding:10px 18px;background:#2463eb;color:white;border:0;border-radius:8px}';
 writeFileSync(join(folder,'css','theme.css'),theme);
 writeFileSync(join(folder,'app.js'),'document.querySelector("#action").addEventListener("click",()=>document.querySelector("#result").textContent="Interaction passed");document.body.dataset.classic="ready";');
 const html='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="css/theme.css"><style>.inline{color:rgb(137,42,19)}</style></head><body><main><h1>HTML 页面预览</h1><p class="nested">Local CSS, nested imports, images and fonts</p><section class="card badge"><strong>Workspace Workbench</strong><p class="inline">本地关联资源完整显示</p></section><section class="card"><img id="logo" src="assets/logo.svg" width="96" height="64" srcset="assets/logo.svg 1x, /html-preview/assets/logo.svg 2x"><p id="result">Ready</p><button id="action">Try interaction</button></section><a href="#result">Jump to result</a></main><script src="app.js"></script><script>document.body.dataset.inline="ready";try{parent.document.body;document.body.dataset.parent="unsafe"}catch{document.body.dataset.parent="blocked"}try{localStorage.getItem("secret");document.body.dataset.storage="unsafe"}catch{document.body.dataset.storage="blocked"}</script></body></html>';
 writeFileSync(join(folder,'page.html'),html);writeFileSync(join(folder,'missing.html'),'<link rel="stylesheet" href="missing.css"><script src="https://cdn.invalid/test.js"></script><p>Readable despite missing resources</p>');writeFileSync(join(folder,'notes.txt'),'Existing text reader remains available.');writeFileSync(join(folder,'guide.md'),'# Existing Markdown\n\n**Still rendered.**');
 writeFileSync(join(folder,'linked.html'),`<!doctype html>
  <link rel="icon" href="assets/logo.svg"><title>页面链接</title>
  <a href="page.html">View page</a><a href="./page.html?mode=test">Test page</a>`);
 writeFileSync(join(folder,'offline.html'),`<!doctype html>
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'">
  <button id="demo">Open offline demo</button>
  <iframe id="stage" sandbox="allow-scripts allow-downloads"></iframe>
  <script>
    document.querySelector('#demo').onclick=()=>{
      document.querySelector('#stage').srcdoc='<button onclick="this.textContent=42">Try demo</button>';
    };
  </script>`);
 client=new DaemonClient({url:`ws://${new URL(ui.url).host}/ws`,clientId:'html-preview-ui',clientType:'mcp',reconnect:{enabled:false},webSocketFactory:(u,o)=>new WebSocket(u,o?.protocols,{headers:o?.headers})});await client.connect();
 const native=await client.createWorkspace({source:{kind:'directory',path:ui.project},title:'HTML preview acceptance',idempotencyKey:'html-preview-native'});assert.ok(native.workspace?.id);
 let executable=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||chromium.executablePath();if(!existsSync(executable)){const cache=join(homedir(),process.platform==='darwin'?'Library/Caches/ms-playwright':'.cache/ms-playwright');const name=readdirSync(cache).filter(n=>n.startsWith('chromium_headless_shell-')).sort().at(-1);executable=join(cache,name,process.platform==='darwin'?'chrome-headless-shell-mac-arm64/chrome-headless-shell':'chrome-headless-shell-linux64/chrome-headless-shell');}
 browser=await chromium.launch({headless:true,executablePath:executable});report.browser=browser.version();
 const context=await browser.newContext({locale:'en-US',viewport:{width:1440,height:1000},colorScheme:'dark'});await context.addInitScript(()=>{window.__htmlUrls=new Set();window.__htmlSaves=[];window.__htmlSaveEvents=[];const make=URL.createObjectURL.bind(URL),revoke=URL.revokeObjectURL.bind(URL);URL.createObjectURL=value=>{const uri=make(value);if(value.type.startsWith('text/html'))window.__htmlUrls.add(uri);return uri;};URL.revokeObjectURL=uri=>{window.__htmlUrls.delete(uri);revoke(uri);};window.showSaveFilePicker=async options=>{const file=await(await navigator.storage.getDirectory()).getFileHandle('html-download-proof',{create:true});window.__htmlSaves.push(options.suggestedName);return {createWritable:async()=>{const writer=await file.createWritable();return {write:bytes=>writer.write(bytes),close:async()=>{await writer.close();window.__htmlSaveEvents.push('closed');},abort:()=>writer.abort()};}};};});
 page=await context.newPage();page.on('pageerror',e=>report.pageErrors.push(e.message));page.on('console',e=>{if(['error','warning'].includes(e.type()))report.console.push(e.text());});
 await openIsolatedWorkbench(page,ui.url,'a');const globalURL=page.url(),nativeURL=new URL(page.url());nativeURL.pathname=nativeURL.pathname.split('/plugin/')[0]+'/workspace/'+native.workspace.id;report.nativeURL=nativeURL.href;await page.goto(nativeURL.href);await page.getByText('HTML preview acceptance',{exact:true}).first().waitFor({timeout:20000});await page.getByRole('button',{name:'Open Workspace Workbench',exact:true}).click();await page.getByRole('tab',{name:'Files',exact:true}).click();
 const select=page.getByTestId('workbench-workspace-selector-toggle');if(!(await select.innerText()).includes('Main workspace')){await select.click();await page.getByText('Main workspace',{exact:true}).filter({visible:true}).last().click();}
 const root=page.locator('[data-file-path=""]'),folderRow=page.locator('[data-file-path="html-preview"]'),file=name=>page.locator(`[data-file-path="html-preview/${name}"]`);await root.waitFor();try{await folderRow.waitFor({timeout:2500});}catch{await root.click();await folderRow.waitFor();}try{await file('page.html').waitFor({timeout:2500});}catch{await folderRow.click();await file('page.html').waitFor();}
 const doc=page.getByTestId('workbench-document-panel'),frame=()=>page.frameLocator('[data-testid="html-preview-frame"]:visible');
 const open=async name=>{await page.getByRole('tab',{name:'Files',exact:true}).click();await file(name).dblclick();await doc.waitFor();await doc.getByRole('tab',{name,exact:true}).waitFor();};
 const menu=async name=>{await doc.getByRole('button',{name:'More file actions',exact:true}).click();await page.getByTestId('document-actions-menu').getByRole('button',{name,exact:true}).click();};
 const ready=async()=>{await frame().locator('body[data-classic="ready"][data-inline="ready"]').waitFor({timeout:30000});};
 if(process.env.WORKBENCH_VERIFY_HTML_MANAGED_ONLY==='1'){
  await verifyManagedHtmlPreview({page,browser,client,ui,native,out,report,check});assert.deepEqual(report.pageErrors,[]);report.ok=true;
 }else{
 await open('page.html');await ready();assert.equal(await frame().locator('.nested').evaluate(e=>getComputedStyle(e).color),'rgb(9, 81, 133)');assert.equal(await frame().locator('.inline').evaluate(e=>getComputedStyle(e).color),'rgb(137, 42, 19)');assert.ok(await frame().locator('#logo').evaluate(e=>e.naturalWidth>0));assert.match(await frame().locator('.badge').evaluate(e=>getComputedStyle(e).backgroundImage),/data:image\/svg/);
 await frame().locator('body').evaluate(async()=>{await document.fonts.ready;});assert.equal(await frame().locator('body').evaluate(()=>[...document.fonts].some(f=>f.family==='PreviewFixture'&&f.status==='loaded')),true);
 await frame().getByRole('button',{name:'Try interaction'}).click();await frame().getByText('Interaction passed',{exact:true}).waitFor();check('Workbench tree opens an actual HTML page with nested CSS, font, background, srcset and working local/inline scripts');
 assert.equal(await frame().locator('body').getAttribute('data-parent'),'blocked');assert.equal(await frame().locator('body').getAttribute('data-storage'),'blocked');assert.equal(await page.getByTestId('html-preview-frame').getAttribute('sandbox'),'allow-scripts');check('Preview has an opaque origin: page scripts cannot read parent DOM or localStorage');
 await doc.screenshot({path:join(out,'desktop-html.png')});report.screenshots.push('desktop-html.png');
 await menu('Source');await doc.getByTestId('document-source-lines').waitFor();assert.ok((await doc.innerText()).includes('<!doctype html>'));await page.waitForFunction(()=>window.__htmlUrls.size===0);await menu('Preview');await ready();check('Source/Preview switches preserve original source and release the old HTML object URL');
 await doc.getByRole('button',{name:'Download',exact:true}).click();await page.waitForFunction(()=>window.__htmlSaveEvents.includes('closed'));assert.equal(await page.evaluate(async()=>{const file=await(await navigator.storage.getDirectory()).getFileHandle('html-download-proof');return(await file.getFile()).text();}),html);check('Download still saves the original HTML byte for byte');
 writeFileSync(join(folder,'css','nested.css'),'@font-face{font-family:PreviewFixture;src:url(../assets/font.ttf)} .nested{color:rgb(19,133,81)}');await page.getByTestId('html-preview-error').getByText('HTML or a linked resource changed. Refresh to preview the new version.',{exact:true}).waitFor({timeout:15000});await page.getByRole('button',{name:'Reload page preview',exact:true}).click();await ready();assert.equal(await frame().locator('.nested').evaluate(e=>getComputedStyle(e).color),'rgb(19, 133, 81)');check('Editing only an imported CSS file invalidates the snapshot; refresh displays the new stylesheet');
 writeFileSync(join(folder,'page.html'),html.replace('<h1>HTML 页面预览</h1>','<h1>HTML 页面预览 — refreshed</h1>'));await page.getByTestId('html-preview-error').waitFor({timeout:15000});await page.getByRole('button',{name:'Reload page preview',exact:true}).click();await ready();await frame().getByRole('heading',{name:'HTML 页面预览 — refreshed',exact:true}).waitFor();check('Reload after an HTML edit adopts the new source version and rebuilds the page');

 await open('offline.html');
 await frame().getByRole('button',{name:'Open offline demo'}).click();
 const demo=frame().frameLocator('#stage');
 await demo.getByRole('button',{name:'Try demo'}).click();
 await demo.getByText('42',{exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:/Some resources unavailable/}).count(),0);
 assert.equal(await frame().locator('#stage').getAttribute('sandbox'),'allow-scripts');
 assert.equal(await demo.locator('body').evaluate(()=>{
   try{parent.document.body;return false;}catch{return location.href==='about:srcdoc'&&origin==='null';}
 }),true);
 check('Offline demo scripts populate an initially empty iframe via srcdoc and stay isolated from the parent');
 await open('linked.html');
 await frame().getByText('View page',{exact:true}).waitFor();
 assert.match(await frame().locator('link[rel="icon"]').getAttribute('href'),/^data:image\/svg\+xml/);
 assert.equal(await frame().locator('a[href]').count(),0);
 assert.equal(await doc.getByRole('button',{name:/Some resources unavailable/}).count(),0);
 await doc.getByRole('button',{name:'Preview limitations',exact:true}).click();
 await doc.getByRole('button',{name:'Open page.html',exact:true}).click();
 await ready();
 check('Local icons load, duplicate links produce one separate host action, and opening the sibling uses the file viewer');
 await open('missing.html');await frame().getByText('Readable despite missing resources').waitFor();await page.getByRole('button',{name:/Some resources unavailable/}).click();assert.match(await page.getByTestId('html-preview-warnings').innerText(),/missing.css/);check('Missing local/CDN resources show explanations while the document remains readable');
 await open('guide.md');await page.getByTestId('document-markdown').getByText('Existing Markdown',{exact:true}).waitFor();await open('notes.txt');await doc.getByTestId('document-source-lines').getByText('Existing text reader remains available.',{exact:true}).waitFor();check('Existing Markdown and text readers remain usable');
 await open('page.html');await ready();

 // Select a real native host file tab using the host's Explorer opening implementation.
 // No plugin props or RPC responses are mocked; the following picker and panel are actual UI.
 const hostModules=await page.evaluate(async()=>{
   const script=[...document.scripts].find(s=>s.defer&&/\/_expo\/static\/js\/web\/index-[a-f0-9]+\.js$/.test(new URL(s.src).pathname));
   const source=await(await fetch(script.src)).text(),chunks=source.split(/(?=__d\(function\()/);
   const find=term=>{const chunk=chunks.find(c=>c.startsWith('__d(function(')&&c.includes(term));if(!chunk)throw Error('Missing host module '+term);return Number(chunk.match(/\},(\d+),\[[\d,]*\]\);/)[1]);};
   return {opener:find('e.openWorkspaceFileFromExplorer='),layout:find('"useWorkspaceLayoutStore",'),keys:find('e.buildWorkspaceTabPersistenceKey='),route:find('e.parseHostWorkspaceRouteFromPathname=')};
 });
 const nativeOpen=async(filePath='html-preview/page.html')=>page.evaluate(({ids,filePath})=>{
   const route=window.__r(ids.route).parseHostWorkspaceRouteFromPathname(location.pathname),layout=window.__r(ids.layout).useWorkspaceLayoutStore;
   const key=window.__r(ids.keys).buildWorkspaceTabPersistenceKey(route);
   window.__r(ids.opener).openWorkspaceFileFromExplorer({filePath,persistenceKey:key,openWorkspaceTabInFocusedPane:(workspaceKey,target,placement)=>layout.getState().openTab({workspaceKey,target,intent:'reveal',placement}),revealWorkspaceTab:()=>{}});
 },{ids:hostModules,filePath});
 await nativeOpen();
 const picker=page.getByText(/^Workbench HTML/).filter({visible:true});await picker.waitFor({timeout:15000});await picker.click();await page.getByRole('button',{name:'Use',exact:true}).click();
 await page.getByTestId('native-html-panel').waitFor();await ready();await frame().getByRole('button',{name:'Try interaction'}).click();await frame().getByText('Interaction passed',{exact:true}).waitFor();check('Official file picker selects Workbench HTML and renders the same working page in the native file tab');
 await page.getByTestId('native-html-panel').getByRole('button',{name:'Source',exact:true}).click();await page.getByTestId('native-html-source').filter({hasText:'<!doctype html>'}).waitFor();await page.getByTestId('native-html-panel').getByRole('button',{name:'Preview',exact:true}).click();await ready();
 await page.getByRole('button',{name:'Open Workspace Workbench',exact:true}).click();await page.getByRole('tab',{name:'Files',exact:true}).click();const selected=page.getByTestId('files-native-selection');await selected.waitFor({timeout:15000});await selected.getByRole('button',{name:'Open page',exact:true}).click();await page.getByTestId('native-html-panel').filter({visible:true}).waitFor();await ready();check('The chat/native file selection strip opens HTML directly with its Open page button');
 await page.getByTestId('native-html-panel').filter({visible:true}).screenshot({path:join(out,'native-file-html.png')});report.screenshots.push('native-file-html.png');
 const originalViewport=page.viewportSize();await page.setViewportSize({width:360,height:800});await page.getByTestId('html-preview-frame').filter({visible:true}).waitFor();await ready();const box=await page.getByTestId('html-preview-frame').filter({visible:true}).boundingBox();assert.ok(box.width>100&&box.width<=360);await page.getByTestId('native-html-panel').filter({visible:true}).screenshot({path:join(out,'mobile-width-html.png')});report.screenshots.push('mobile-width-html.png');await page.setViewportSize(originalViewport);check('A 360px viewport keeps the HTML container and controls usable');

 await nativeOpen(join(external,'outside.html'));
 const externalLabel=page.getByTestId('external-preview-readonly').filter({visible:true});
 await Promise.race([picker.waitFor(),externalLabel.waitFor()]);
 if(await picker.isVisible()){await picker.click();await page.getByRole('button',{name:'Use',exact:true}).click();}
 await externalLabel.waitFor();await frame().getByText('External interaction').click();await frame().getByText('42',{exact:true}).waitFor();
 assert.equal(await frame().locator('body').getAttribute('data-leaked'),null);
 check('Native external HTML opens read-only with inline interaction and no access to adjacent scripts');
 const phoneState=await context.storageState();for(const origin of phoneState.origins)origin.localStorage=origin.localStorage.filter(item=>item.name!=='workspace-layout-state');writeFileSync(join(out,'storage.json'),JSON.stringify(phoneState));
 const desktopPage=page;
 const phone=await browser.newContext({locale:'en-US',storageState:join(out,'storage.json'),viewport:{width:360,height:800},deviceScaleFactor:2,isMobile:true,hasTouch:true,colorScheme:'light'});page=await phone.newPage();await page.bringToFront();page.on('pageerror',e=>report.pageErrors.push(e.message));
 await page.goto(globalURL);await selectGlobalWorkbenchProject(page,'a');await page.getByRole('tab',{name:'Files',exact:true}).tap();
 const mobileRoot=page.locator('[data-file-path=""]'),mobileFolder=page.locator('[data-file-path="html-preview"]'),mobileFile=page.locator('[data-file-path="html-preview/page.html"]');try{await mobileFile.waitFor({timeout:2500});}catch{try{await mobileFolder.waitFor({timeout:1500});}catch{await mobileRoot.tap();await mobileFolder.waitFor();}await mobileFolder.tap();await mobileFile.waitFor();}
 await mobileFile.tap();await page.getByTestId('workbench-document-panel').waitFor();await ready();
 const iframe=page.getByTestId('html-preview-frame').filter({visible:true}),handle=await iframe.elementHandle();
 const unobscured=()=>handle.evaluate(el=>{const b=el.getBoundingClientRect(),top=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);return el===top||el.contains(top);});
 if(!await unobscured()){const close=page.getByRole('button',{name:/Close.*(?:Explorer|sidebar)/i});if(await close.count())await close.first().tap();else await page.touchscreen.tap(10,400);}
 await page.waitForFunction(el=>{const b=el.getBoundingClientRect(),top=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);return el===top||el.contains(top);},handle);
 const action=frame().getByRole('button',{name:'Try interaction'});
 await action.tap();
 await frame().getByText('Interaction passed',{exact:true}).waitFor();
 for(const width of [320,360,480]){await page.setViewportSize({width,height:800});const b=await iframe.boundingBox();assert.ok(b.width>100&&b.width<=width);const header=page.getByTestId('document-header');for(const name of ['Back to files','Download','More file actions']){const action=await header.getByRole('button',{name,exact:true}).boundingBox();assert.ok(action.x>=0&&action.x+action.width<=width+.5);}}
 await page.setViewportSize({width:360,height:800});await page.getByTestId('workbench-document-panel').screenshot({path:join(out,'mobile-touch-html.png')});report.screenshots.push('mobile-touch-html.png');check('Mobile touch emulation: one tap opens HTML, in-page interaction works, and 320/360/480px controls stay in bounds');
 report.mobile={kind:'Chromium touch emulation, not physical Pocket/Android verification',viewport:page.viewportSize(),url:page.url(),title:await page.title()};

 await phone.close();
 const compatibility=await browser.newContext({locale:'en-US',viewport:{width:360,height:800}});page=await compatibility.newPage();page.on('pageerror',e=>report.pageErrors.push(e.message));
 const read=readHtmlPreview(async operation=>{const response=await client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.html-preview',{source:{kind:'native',workspaceId:native.workspace.id,path:'html-preview/page.html'},operation});if(!response.ok)throw Error(response.error?.message);return response.result;},()=>{},{Blob,URL:{createObjectURL:()=> 'blob:compatibility-proof',revokeObjectURL(){}},location:{origin:'https://appassets.androidplatform.net'}});
 try{const loaded=await read.result;assert.ok(loaded.srcDoc);await page.setContent('<base href="https://appassets.androidplatform.net/workspace/fixture"><iframe data-testid="html-preview-frame" sandbox="allow-scripts" referrerpolicy="no-referrer" style="border:0;width:100%;height:750px"></iframe>');await page.getByTestId('html-preview-frame').evaluate((element,html)=>element.srcdoc=html,loaded.srcDoc);await ready();assert.equal(await frame().locator('.nested').evaluate(e=>getComputedStyle(e).color),'rgb(19, 133, 81)');await frame().getByRole('button',{name:'Try interaction'}).click();await frame().getByText('Interaction passed',{exact:true}).waitFor();await frame().getByRole('link',{name:'Jump to result',exact:true}).click();assert.equal(await frame().locator('body').evaluate(()=>location.href),'about:srcdoc');assert.equal(await frame().locator('body').getAttribute('data-parent'),'blocked');await page.screenshot({path:join(out,'pocket-srcdoc-browser-proof.png')});report.screenshots.push('pocket-srcdoc-browser-proof.png');check('Pocket srcdoc compatibility branch: actual snapshot renders in a browser with local CSS/scripts and fragment links remaining inside the isolated document');}
 finally{read.release();await compatibility.close();page=desktopPage;}


 report.page={url:page.url(),title:await page.title(),meaningful:await page.getByTestId('native-html-panel').filter({visible:true}).isVisible()};assert.equal(await page.locator('vite-error-overlay,nextjs-portal').count(),0);assert.deepEqual(report.pageErrors,[]);report.ok=true;
 await verifyManagedHtmlPreview({page,browser,client,ui,native,out,report,check});assert.deepEqual(report.pageErrors,[]);
 }
}catch(error){report.ok=false;report.error=String(error.stack||error);process.exitCode=1;if(page){await page.screenshot({path:join(out,'failure.png')}).catch(()=>{});writeFileSync(join(out,'failure.txt'),await page.locator('body').innerText().catch(()=>''));}}
finally{await browser?.close();await client?.close?.();if(host){if(ui)writeFileSync(ui.continueFile,'continue');else host.kill('SIGTERM');report.hostExit=await exited;if(report.hostExit!==0){report.ok=false;process.exitCode=1;}}writeFileSync(join(out,'host.log'),logs);writeFileSync(join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));}
