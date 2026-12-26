import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {basename,dirname,join,relative} from 'node:path';
import {configureIsolatedPluginConsent} from './ui-project-selection.mjs';

/** Exercise the real host's file opener, rather than replacing file-panel props. */
export async function nativeFileTabOpener(page){
 const ids=await page.evaluate(async()=>{
  const script=[...document.scripts].find(s=>s.defer&&/\/_expo\/static\/js\/web\/index-[a-f0-9]+\.js$/.test(new URL(s.src).pathname));
  const source=await(await fetch(script.src)).text(),chunks=source.split(/(?=__d\(function\()/);
  const find=term=>{const chunk=chunks.find(c=>c.startsWith('__d(function(')&&c.includes(term));if(!chunk)throw Error('Missing host module '+term);return Number(chunk.match(/\},(\d+),\[[\d,]*\]\);/)[1]);};
  return {opener:find('e.openWorkspaceFileFromExplorer='),layout:find('"useWorkspaceLayoutStore",'),keys:find('e.buildWorkspaceTabPersistenceKey='),route:find('e.parseHostWorkspaceRouteFromPathname=')};
 });
 return async path=>{
  await page.evaluate(({ids,path})=>{
   const route=window.__r(ids.route).parseHostWorkspaceRouteFromPathname(location.pathname),layout=window.__r(ids.layout).useWorkspaceLayoutStore;
   const key=window.__r(ids.keys).buildWorkspaceTabPersistenceKey(route);
   window.__r(ids.opener).openWorkspaceFileFromExplorer({filePath:path,persistenceKey:key,openWorkspaceTabInFocusedPane:(workspaceKey,target,placement)=>layout.getState().openTab({workspaceKey,target,intent:'reveal',placement}),revealWorkspaceTab:()=>{}});
  },{ids,path});
 };
}
async function chooseWorkbench(page,path){
 const picker=page.getByText(/^Workbench HTML/).filter({visible:true}),panel=page.getByTestId('native-html-panel').filter({visible:true,hasText:basename(path)});
 await Promise.race([picker.last().waitFor(),panel.waitFor()]);
 if(await picker.last().isVisible()){await picker.last().click();await page.getByRole('button',{name:/^(Use|使用)$/,exact:true}).filter({visible:true}).last().click();}
 await panel.waitFor();return panel;
}
export async function verifyManagedHtmlPreview({page,browser,client,ui,native,out,report,check}){
 assert.match(ui.project,/^\/(?:private\/)?tmp\/wb-live-[^/]+\/a$/);
 const registry=join(dirname(ui.project),'projects.json'),config=join(ui.project,'.workspace-workbench','project.json');
 mkdirSync(dirname(config),{recursive:true});
 writeFileSync(config,JSON.stringify({schemaVersion:1,sourceRoot:ui.project,workspaceRoot:dirname(config),stateRoot:join(dirname(config),'state'),
  recordsRoot:join(dirname(config),'state','records'),treesRoot:join(dirname(config),'worktrees'),socketPath:join(dirname(config),'html.sock'),
  project:{id:'managed-html-preview'},repositories:[{id:'one',path:'one'}],discovery:{mode:'manual'},management:{enabled:true}}));
 const registered=JSON.parse(readFileSync(registry,'utf8'));registered.configs.push(config);writeFileSync(registry,JSON.stringify(registered));
 const query=(method,params)=>client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.query',{projectConfig:config,method,params});
 const created=await query('workspace.create',{name:'deploy-dingtalk-cards',repositories:['one'],requestId:'html-managed-regression'});assert.equal(created.ok,true,JSON.stringify(created));
 const workspace=created.result,design=join(workspace.treePath,'.workspace','design');mkdirSync(design,{recursive:true});
 const reported=process.env.WORKBENCH_HTML_REPORTED_FILE;
 const text=reported?readFileSync(reported,'utf8'):'<style>.card{padding:24px;background:#f1f5fb;color:#162235;font:18px sans-serif}</style><section id="dt-card-proposals" class="card"><h1>notify</h1><p>生产发布 · 已成功</p><button data-choose="服务优先" onclick="document.querySelector(\'.choice-result\').textContent=\'已选：服务优先\'">选择「服务优先」</button><p class="choice-result"></p></section>';
 const full=join(design,'dingtalk-card-proposals.html'),file=relative(ui.project,full),htm=relative(ui.project,join(design,'proposals-copy.htm'));
 writeFileSync(full,text);writeFileSync(join(design,'proposals-copy.htm'),text);
 const call=operation=>client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.html-preview',{source:{kind:'native',workspaceId:native.workspace.id,path:file},operation});
 const snapshot=await call({action:'create',requestId:'managed-path-rpc'});assert.equal(snapshot.ok,true,JSON.stringify(snapshot));assert.deepEqual(snapshot.result.warnings,[]);
 await call({action:'release',snapshotId:snapshot.result.snapshotId});
 const versions=await query('files.request',{action:'versions',workspaceId:workspace.id,paths:[]});assert.equal(versions.ok,true,JSON.stringify(versions));
 const inFiles=await client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.html-preview',{source:{kind:'workbench',projectConfig:config,workspaceId:workspace.id,instance:versions.result.instance,path:'.workspace/design/dingtalk-card-proposals.html'},operation:{action:'create',requestId:'managed-file-page'}});
 assert.equal(inFiles.ok,true,JSON.stringify(inFiles));
 check('Both real plugin RPC entry points preview a registered .workspace-workbench/worktrees/.../.workspace/design HTML file without treating the whole tree as internal metadata');
 const open=await nativeFileTabOpener(page);await open(file);const panel=await chooseWorkbench(page,file);
 const frame=()=>page.frameLocator('[data-testid="html-preview-frame"]:visible');
 await frame().locator('#dt-card-proposals').waitFor();await frame().getByRole('button',{name:'选择「服务优先」',exact:true}).click();
 await frame().locator('.choice-result').filter({hasText:'已选：服务优先'}).waitFor();assert.equal(await panel.getByTestId('html-preview-error').count(),0);
 await panel.screenshot({path:join(out,'reported-managed-html-desktop.png')});report.screenshots.push('reported-managed-html-desktop.png');
 await panel.getByRole('button',{name:'Source',exact:true}).click();await panel.getByTestId('native-html-source').filter({hasText:'dt-card-proposals'}).waitFor();
 await panel.getByRole('button',{name:'Preview',exact:true}).click();await frame().locator('#dt-card-proposals').waitFor();
 await open(htm);const htmPanel=await chooseWorkbench(page,htm);await frame().locator('#dt-card-proposals').waitFor();
 check('The actual Open with → Workbench HTML picker renders the reported design, runs its local interaction, preserves source switching and also opens .htm');
 const mobileState=await page.context().storageState();
 // Keep connection/consent, but do not replay desktop file tabs and their
 // pending Open-with sheets in front of the mobile action under test.
 for(const origin of mobileState.origins)origin.localStorage=origin.localStorage.filter(item=>item.name!=='workspace-layout-state');
 writeFileSync(join(out,'managed-storage.json'),JSON.stringify(mobileState));
 const phone=await browser.newContext({locale:'en-US',storageState:join(out,'managed-storage.json'),viewport:{width:360,height:800},deviceScaleFactor:2,isMobile:true,hasTouch:true,colorScheme:'dark'});
 const mobile=await phone.newPage();await mobile.bringToFront();mobile.on('pageerror',error=>report.pageErrors.push(error.message));mobile.on('console',message=>{if(['error','warning'].includes(message.type()))report.console.push('mobile: '+message.text());});
 try{
  await configureIsolatedPluginConsent(mobile,ui.url);await mobile.goto(report.nativeURL);await mobile.getByText('HTML preview acceptance',{exact:true}).first().waitFor();
  const openMobile=await nativeFileTabOpener(mobile);await openMobile(file);const mobilePanel=await chooseWorkbench(mobile,file);
  const mobileFrame=mobile.frameLocator('[data-testid="html-preview-frame"]:visible');await mobileFrame.locator('#dt-card-proposals').waitFor();
  const mobileButton=mobileFrame.getByRole('button',{name:'选择「服务优先」',exact:true});
  const targetBox=await mobileButton.boundingBox();
  await mobile.waitForFunction(box=>document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)?.getAttribute('data-testid')==='html-preview-frame',targetBox,{timeout:10000});
  // The native picker closes with a translated bottom-sheet animation. Wait
  // for that transition before touch targeting inside its cross-origin frame.
  await mobile.waitForTimeout(750);
  await mobileButton.tap();await mobileFrame.locator('.choice-result').filter({hasText:'已选：服务优先'}).waitFor();
  for(const width of [320,360,480]){await mobile.setViewportSize({width,height:800});const bounds=await mobilePanel.boundingBox();assert.ok(bounds.width>100&&bounds.width<=width+1);assert.equal(await mobilePanel.getByTestId('html-preview-error').count(),0);}
  await mobile.setViewportSize({width:360,height:800});await mobile.screenshot({path:join(out,'reported-managed-html-mobile.png')});report.screenshots.push('reported-managed-html-mobile.png');
  check('Mobile touch emulation opens the same managed design through the host picker, its button works and the preview remains within 320/360/480px');
 }catch(error){await mobile.screenshot({path:join(out,'managed-mobile-failure.png')}).catch(()=>{});writeFileSync(join(out,'managed-mobile-failure.txt'),await mobile.locator('body').innerText());throw error;}
 finally{await phone.close();}
 await client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.html-preview',{source:{kind:'workbench',projectConfig:config,workspaceId:workspace.id,instance:versions.result.instance,path:'.workspace/design/dingtalk-card-proposals.html'},operation:{action:'release',snapshotId:inFiles.result.snapshotId}});
 const rootNative=await client.createWorkspace({source:{kind:'directory',path:workspace.treePath},title:'Managed root HTML acceptance',idempotencyKey:'managed-root-html'});
 const rootRead=await client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.html-preview',{source:{kind:'native',workspaceId:rootNative.workspace.id,path:'.workspace/design/dingtalk-card-proposals.html'},operation:{action:'create',requestId:'managed-native-root'}});
 assert.equal(rootRead.ok,true,JSON.stringify(rootRead));
 await client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.html-preview',{source:{kind:'native',workspaceId:rootNative.workspace.id,path:'.workspace/design/dingtalk-card-proposals.html'},operation:{action:'release',snapshotId:rootRead.result.snapshotId}});
 check('A native session already rooted at the registered worktree reads the same design with the same scope rules');

 // Open a managed gallery from a different project. The original native
 // session must remain denied even when the user can choose its owner.
 const gallery=join(workspace.treePath,'one','.local','review'),galleryFile=join(gallery,'output','review.html');
 for(const folder of ['before','after','output'])mkdirSync(join(gallery,folder),{recursive:true});
 for(const folder of ['before','after'])writeFileSync(join(gallery,folder,'phone.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP9sAAAAASUVORK5CYII=','base64'));
 writeFileSync(galleryFile,`<button>Compare</button><main></main><script>
   const show=folder=>{const img=new Image();img.src='../'+folder+'/phone.png';document.querySelector('main').append(img)};
   show('after');document.querySelector('button').onclick=()=>show('before');
 </script>`);
 const other=await client.createWorkspace({source:{kind:'directory',path:join(dirname(ui.project),'b')},title:'Other project',idempotencyKey:'preview-other'});
 const otherId=other.workspace.id;
 const direct=await client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.html-preview',{source:{kind:'native',workspaceId:otherId,path:galleryFile},operation:{action:'create',requestId:'outside-managed'}});
 assert.equal(direct.error?.code,'path_outside_root');
 const destination=new URL(report.nativeURL);destination.pathname=destination.pathname.replace(native.workspace.id,otherId);
 await page.goto(destination.href);await page.getByText('Other project',{exact:true}).first().waitFor();
 const otherOpen=await nativeFileTabOpener(page);await otherOpen(galleryFile);
 const choice=await chooseWorkbench(page,galleryFile);
 await choice.getByTestId('html-preview-owner').waitFor();
 assert.equal(await choice.locator('iframe').count(),0);
 await choice.getByTestId('html-preview-owner').click();
 await frame().locator('main img').first().waitFor({state:'attached'});
 await frame().getByRole('button',{name:'Compare'}).click();
 await frame().locator('main img[src^="data:image/png"]').nth(1).waitFor({state:'attached',timeout:10000});
 for(const img of await frame().locator('main img').all()){
   await img.evaluate(el=>el.decode());
   assert.equal(await img.evaluate(el=>el.naturalWidth),1);
 }
 await page.getByTestId('native-html-panel').filter({visible:true}).getByRole('button',{name:'Back',exact:true}).click();
 await choice.getByTestId('html-preview-owner').waitFor();
 assert.equal(await choice.locator('iframe').count(),0);
 check('An explicit owner preview renders dynamically selected sibling images without expanding the native session');
}
