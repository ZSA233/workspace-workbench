import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,symlink,truncate} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {parse,defaultTreeAdapter as tree} from 'parse5';
import {loadConfig} from '../server/backend/config.ts';
import {Service} from '../server/backend/service.ts';
import {HtmlPreviews} from '../server/backend/html-preview.ts';
import {buildHtml,HTML_POLICY} from '../server/backend/html-preview-builder.ts';
import {nativeHtmlFiles} from '../server/html-preview.ts';
import {locateHtmlWorkspace} from '../server/backend/html-preview-location.ts';
import {HTML_CHUNK_BYTES,HTML_RESOURCE_BYTES,HTML_SOURCE_BYTES,HTML_SNAPSHOT_BYTES,HTML_CACHE_BYTES,type HtmlSnapshot,type HtmlOperation} from '../shared/html-preview.ts';
async function fixture(){
 const root=await mkdtemp(join(tmpdir(),'wb-html-')),repo=join(root,'repo');await mkdir(repo);execFileSync('git',['-C',repo,'init','-q']);
 const config=join(root,'project.json');await writeFile(config,JSON.stringify({schemaVersion:1,sourceRoot:root,repositories:[{id:'repo',path:'repo'}],management:{enabled:true}}));
 const service=new Service(loadConfig(config)),workspaceId=service.workspaces.list()[0].id;
 const instance=(await service.files.roots.context(workspaceId)).instance;
 const call=(path:string,operation:HtmlOperation)=>service.handle('html.preview',{workspaceId,instance,path,operation});
 async function create(path='page.html'){return await call(path,{action:'create',requestId:Math.random().toString(36).slice(2)}) as HtmlSnapshot;}
 async function content(path:string,snapshot:HtmlSnapshot){const parts:Buffer[]=[];for(let offset=0;offset<snapshot.size;offset+=HTML_CHUNK_BYTES){const part=await call(path,{action:'read',snapshotId:snapshot.snapshotId,offset});parts.push(Buffer.from(part.data,'base64'));}return Buffer.concat(parts).toString();}
 return {root,repo,service,call,create,content,workspaceId,instance,async close(){await service.close();await rm(root,{recursive:true,force:true});}};
}
function elements(html:string){const nodes:any[]=[];const visit=(n:any)=>{if(tree.isElementNode(n))nodes.push(n);for(const child of n.childNodes||[])visit(child);};visit(parse(html));return nodes;}
const attr=(n:any,name:string)=>n.attrs.find((a:any)=>a.name===name)?.value;
const decoded=(uri:string)=>Buffer.from(uri.split(',').slice(1).join(',').split('#')[0],'base64').toString();
test('real workspace packages relative/root paths, nested imports, srcset, fonts, styles and classic scripts',async()=>{
 const f=await fixture();try{
  await mkdir(join(f.root,'页面 assets/css'),{recursive:true});
  await writeFile(join(f.root,'pixel.png'),Buffer.from('89504e470d0a1a0a','hex'));
  await writeFile(join(f.root,'font.woff2'),'font-bytes');
  await writeFile(join(f.root,'页面 assets/css/theme.css'),'@import "nested.css" screen; .box{background:url("/pixel.png?v=2")}');
  await writeFile(join(f.root,'页面 assets/css/nested.css'),'@font-face{font-family:Test;src:url(../../font.woff2)}');
  await writeFile(join(f.root,'页面 assets/app.js'),'document.body.dataset.classic="yes"; const tricky="</script>";');
  await writeFile(join(f.root,'页面 assets/page.html'),'<link rel="stylesheet" href="css/theme.css"><style>.inline{background:url(../pixel.png)}</style><div style="background:url(/pixel.png)"></div><img src="/pixel.png" srcset="/pixel.png 1x, ../pixel.png 2x"><script src="app.js"></script><script>window.inline=true</script>');
  const snapshot=await f.create('页面 assets/page.html'),html=await f.content('页面 assets/page.html',snapshot),nodes=elements(html);
  assert.deepEqual(snapshot.warnings,[]);assert.equal(snapshot.protocol,1);assert.match(attr(nodes.find(n=>n.tagName==='meta'),'content'),/connect-src 'none'/);
  const css=decoded(attr(nodes.find(n=>n.tagName==='link'),'href'));assert.match(css,/data:image\/png/);assert.match(decoded(css.match(/@import "([^"]+)/)![1]),/data:font\/woff2/);
  const img=nodes.find(n=>n.tagName==='img');assert.equal((attr(img,'srcset').match(/data:image\/png/g)||[]).length,2);
  const scripts=nodes.filter(n=>n.tagName==='script');assert.match(decoded(attr(scripts.find(n=>attr(n,'src')),'src')),/<\/script>/);assert.equal(scripts.length,3);
  assert.equal((await f.service.handle('files.request',{action:'tasks'})).tasks.length,0);
  assert.equal(f.service.health().htmlPreviewProtocol,1);
 }finally{await f.close();}
});
test('HTML UTF-8/UTF-16 and CSS UTF-16 are decoded before serialization',async()=>{
 const f=await fixture();try{
  const source='<meta charset="utf-16"><link rel="stylesheet" href="theme.css"><p>中文😀</p>';
  await writeFile(join(f.root,'theme.css'),Buffer.concat([Buffer.from([254,255]),Buffer.from('p{color:red}','utf16le').swap16()]));
  for(const [name,bytes]of [['utf8.html',Buffer.from(source)],['le.html',Buffer.concat([Buffer.from([255,254]),Buffer.from(source,'utf16le')])],['be.html',Buffer.concat([Buffer.from([254,255]),Buffer.from(source,'utf16le').swap16()])]] as const){await writeFile(join(f.root,name),bytes);const html=await f.content(name,await f.create(name));assert.match(html,/中文😀/);assert.match(html,/charset="utf-8"/);assert.ok(!html.includes('charset="utf-16"'));}
 }finally{await f.close();}
});
test('missing, circular, external and module resources leave a readable page with warnings',async()=>{
 const f=await fixture();try{
  await writeFile(join(f.root,'page.html'),'<base href="https://external.invalid/"><meta http-equiv="refresh" content="0;url=https://external.invalid/"><link rel="stylesheet" href="a.css"><link rel="stylesheet" href="missing.css"><img src="https://external.invalid/x.png"><script src="https://external.invalid/lib.js"></script><script type="module" src="app.js"></script><iframe src="https://external.invalid/"></iframe><p>still readable</p>');
  await writeFile(join(f.root,'a.css'),'@import "b.css";p{color:red}');await writeFile(join(f.root,'b.css'),'@import "a.css";');
  const snapshot=await f.create(),html=await f.content('page.html',snapshot);assert.match(html,/still readable/);assert.ok(snapshot.warnings.some(w=>w.includes('Circular')));assert.ok(snapshot.warnings.some(w=>w.includes('missing.css')));assert.ok(snapshot.warnings.some(w=>w.includes('modules')));assert.ok(!html.includes('https://external.invalid'));assert.ok(!html.includes('<iframe'));
  await writeFile(join(f.root,'missing.css'),'p{color:blue}');await assert.rejects(f.call('page.html',{action:'validate',snapshotId:snapshot.snapshotId}),e=>(e as any).code==='file_source_changed');
 }finally{await f.close();}
});
test('offline previews keep dynamic and static srcdoc frames under the preview sandbox and CSP',async()=>{
 const f=await fixture();try{
  await writeFile(join(f.root,'page.html'),`<meta http-equiv="Content-Security-Policy" content="frame-src *">
   <iframe id="stage" title="离线交互" sandbox="allow-scripts allow-downloads allow-same-origin" allow="camera" allowfullscreen></iframe>
   <script>document.querySelector('#stage').srcdoc='<p>动态内容</p>'</script>
   <iframe src="about:blank" srcdoc="&lt;p&gt;静态内容&lt;/p&gt;"></iframe>
   <iframe sandbox srcdoc="no scripts"></iframe>
   <iframe sandbox="allow-forms" src=""></iframe>`);
  const snapshot=await f.create(),nodes=elements(await f.content('page.html',snapshot));
  assert.deepEqual(snapshot.warnings,[]);
  const policies=nodes.filter(n=>attr(n,'http-equiv')==='Content-Security-Policy');
  assert.deepEqual(policies.map(n=>attr(n,'content')),[HTML_POLICY]);
  assert.match(HTML_POLICY,/frame-src 'none'/);
  const frames=nodes.filter(n=>n.tagName==='iframe');
  assert.deepEqual(frames.map(n=>attr(n,'sandbox')),['allow-scripts','allow-scripts','','']);
  for(const frame of frames){
   assert.equal(attr(frame,'src'),undefined);
   assert.equal(attr(frame,'referrerpolicy'),'no-referrer');
   assert.equal(attr(frame,'allow'),undefined);
   assert.equal(attr(frame,'allowfullscreen'),undefined);
  }
  assert.equal(attr(frames[0],'id'),'stage');
  assert.equal(attr(frames[0],'title'),'离线交互');
  assert.equal(attr(frames[1],'srcdoc'),'<p>静态内容</p>');
 }finally{await f.close();}
});
test('frame URLs and page refresh remain blocked without reading frame dependencies',async()=>{
 const sources=['child.html','/preview.html','https://external.invalid/','data:text/html,test','blob:null/preview','javascript:void(0)'];
 const source='<meta http-equiv="refresh" content="0; url=child.html">'+sources.map(src=>`<iframe src="${src}"></iframe>`).join('');
 const reads:string[]=[];
 const result=await buildHtml({key:'frames',read:async name=>{reads.push(name);return {bytes:Buffer.from(source),version:'v'};},stat:async()=>'v'},'page.html',new AbortController().signal);
 assert.deepEqual(reads,['page.html']);
 assert.deepEqual(result.warnings,['Omitted element: meta','Omitted element: iframe']);
 assert.doesNotMatch(result.bytes.toString(),/<iframe|http-equiv="refresh"/i);
});
test('icons use the asset pipeline while local page links are optional, deduplicated host actions',async()=>{
 const f=await fixture();try{
  await writeFile(join(f.root,'mark.svg'),'<svg>'+(' '.repeat(1200))+'</svg>');
  await writeFile(join(f.root,'page.html'),`<title>本地试玩室</title><link rel="shortcut ICON" href="./mark.svg">
   <a href="./index.html">普通游玩</a><a href="index.html?mode=sample&amp;id=private">试玩</a>
   <a href="%E5%85%B6%E4%BB%96.htm#section">更多</a><a href="#section">本页</a>
   <a href="../outside.html"></a><a href="//external.invalid/a.html"></a><a href="a%2fb.html"></a>
   <a href="https:remote.html"></a><a href="page.html"></a><a download href="other.html"></a>`);
  const snapshot=await f.create(),html=await f.content('page.html',snapshot),nodes=elements(html);
  assert.deepEqual(snapshot.warnings,['Page navigation is unavailable in file preview']);
  assert.deepEqual(snapshot.links,['index.html','其他.htm']);
  assert.deepEqual(nodes.filter(n=>n.tagName==='a').map(n=>attr(n,'href')).filter(Boolean),['#section']);
  assert.ok(!html.includes('private'));
  assert.ok(html.slice(0,1024).includes('charset="utf-8"'));
  assert.ok(html.indexOf('charset="utf-8"')<html.indexOf('<title>'));
  assert.match(attr(nodes.find(n=>n.tagName==='link'),'href'),/^data:image\/svg\+xml;base64,/);
  await writeFile(join(f.root,'index.html'),'new page');
  await f.call('page.html',{action:'validate',snapshotId:snapshot.snapshotId});
  await writeFile(join(f.root,'mark.svg'),'<svg/>');
  await assert.rejects(f.call('page.html',{action:'validate',snapshotId:snapshot.snapshotId}),e=>(e as any).code==='file_source_changed');
 }finally{await f.close();}
});
test('missing, blocked and protected icons still report a resource failure',async()=>{
 const f=await fixture();try{
  await writeFile(join(f.root,'page.html'),'<link rel="icon" href="missing.ico"><link rel="icon" href="https://external.invalid/mark.svg"><link rel="icon" href=".git/config">');
  const snapshot=await f.create();
  assert.deepEqual(snapshot.warnings,['Unavailable resource: missing.ico','Blocked resource: https://external.invalid/mark.svg','Unavailable resource: .git/config']);
  assert.doesNotMatch(await f.content('page.html',snapshot),/<link/);
 }finally{await f.close();}
});
test('dependency changes invalidate every read and validation, even when HTML itself is unchanged',async()=>{
 const f=await fixture();try{
  await writeFile(join(f.root,'page.html'),'<link rel="stylesheet" href="theme.css"><p>unchanged</p>');await writeFile(join(f.root,'theme.css'),'p{color:red}');
  const snapshot=await f.create();await writeFile(join(f.root,'theme.css'),'p{color:blue}');
  await assert.rejects(f.call('page.html',{action:'read',snapshotId:snapshot.snapshotId,offset:0}),e=>(e as any).code==='file_source_changed');
  const refreshed=await f.create();assert.notEqual(refreshed.snapshotId,snapshot.snapshotId);assert.match(decoded(attr(elements(await f.content('page.html',refreshed)).find(n=>n.tagName==='link'),'href')),/blue/);
  await f.call('page.html',{action:'release',snapshotId:refreshed.snapshotId});await assert.rejects(f.call('page.html',{action:'read',snapshotId:refreshed.snapshotId,offset:0}),/expired/);
 }finally{await f.close();}
});
test('preview source versions and Workspace instances must match the selection',async()=>{
 const f=await fixture();try{
  await writeFile(join(f.root,'page.html'),'<p>one</p>');const page=await f.service.handle('files.request',{action:'document',workspaceId:f.workspaceId,path:'page.html'});await writeFile(join(f.root,'page.html'),'<p>two</p>');
  await assert.rejects(f.call('page.html',{action:'create',requestId:'old',version:page.version}),e=>(e as any).code==='file_source_changed');
  await assert.rejects(f.service.handle('html.preview',{workspaceId:f.workspaceId,instance:'replaced',path:'page.html',operation:{action:'create',requestId:'instance'}}),e=>(e as any).code==='workspace_instance_changed');
 }finally{await f.close();}
});
test('path traversal, internal metadata and symlink resources are never embedded',async()=>{
 const f=await fixture();try{
  await writeFile(join(f.root,'secret.css'),'SECRET_MUST_NOT_APPEAR');await symlink(join(f.root,'secret.css'),join(f.root,'alias.css'));await symlink(f.repo,join(f.root,'aliasdir'));
  await writeFile(join(f.root,'page.html'),'<link rel="stylesheet" href="../secret.css"><link rel="stylesheet" href="alias.css"><link rel="stylesheet" href="aliasdir/style.css"><link rel="stylesheet" href=".git/config"><link rel="stylesheet" href="%2e%2e/secret.css">');
  const snapshot=await f.create(),html=await f.content('page.html',snapshot);assert.equal(snapshot.warnings.length,5);assert.ok(!html.includes('SECRET_MUST_NOT_APPEAR'));
  await assert.rejects(f.create('../page.html'));await assert.rejects(f.create('aliasdir/page.html'));await assert.rejects(f.create('repo/.git/config'));
 }finally{await f.close();}
});
test('inline HTML above 2 MiB works from both file trees with separate page and parser limits',async()=>{
 const mib=1024*1024;
 assert.equal(HTML_SOURCE_BYTES,128*mib);
 assert.equal(HTML_SNAPSHOT_BYTES,256*mib);
 assert.equal(HTML_CACHE_BYTES,512*mib);
 const f=await fixture(), previews=new HtmlPreviews();
 try{
  const page='<script>const picture="data:image/png;base64,'+'A'.repeat(3*mib)+'";</script><p>ready</p>';
  await writeFile(join(f.root,'page.html'),page);
  const snapshot=await f.create();
  assert.ok(snapshot.size>page.length);
  assert.ok((await f.content('page.html',snapshot)).includes('<p>ready</p>'));
  const host:any={run:async(fn:any)=>fn({workspaces:{ref:()=>({refresh:async()=>({workspaceDirectory:f.root})})}})};
  const native=await nativeHtmlFiles(host,'session','page.html',async()=>undefined);
  const opened=await previews.request(native.files,native.path,{action:'create',requestId:'large-inline'}) as HtmlSnapshot;
  assert.equal(opened.sha256,snapshot.sha256);
  await truncate(join(f.root,'page.html'),HTML_SOURCE_BYTES+1);
  await assert.rejects(previews.request(native.files,native.path,{action:'create',requestId:'too-large'}),
    (e:any)=>e.code==='html_preview_limit'&&e.details.messageZh.includes('HTML 主文件')&&e.message.includes('134217729 B'));
 }finally{previews.close();await f.close();}
});

test('file, expanded snapshot and dependency-count budgets fail without creating transfer tasks',async()=>{
 const f=await fixture();try{
  await writeFile(join(f.root,'page.html'),'');await truncate(join(f.root,'page.html'),HTML_SOURCE_BYTES+1024*1024);await assert.rejects(f.create(),(e:any)=>e.code==='html_preview_limit'&&/HTML file .*129 MiB.*128 MiB/.test(e.message));
  await writeFile(join(f.root,'page.html'),'<img src="large.png">');await writeFile(join(f.root,'large.png'),'');await truncate(join(f.root,'large.png'),HTML_RESOURCE_BYTES+1);await assert.rejects(f.create(),(e:any)=>e.code==='html_preview_limit'&&/Linked resource .*67108865 B.*64 MiB/.test(e.message));
  let html='';for(let i=0;i<129;i++){const path=`r${i}.png`;await writeFile(join(f.root,path),'x');html+=`<img src="${path}">`;}await writeFile(join(f.root,'page.html'),html);await assert.rejects(f.create(),e=>(e as any).code==='html_preview_limit');
  const image='<img src="full.png">';
  await writeFile(join(f.root,'full.png'),Buffer.alloc(3*1024*1024));
  await writeFile(join(f.root,'page.html'),image.repeat(5));
  const large=await f.create();
  assert.ok(large.size>16*1024*1024&&large.size<HTML_SNAPSHOT_BYTES);
  await f.call('page.html',{action:'release',snapshotId:large.snapshotId});
  await writeFile(join(f.root,'page.html'),image.repeat(64));
  await assert.rejects(f.create(),(e:any)=>e.code==='html_preview_limit'&&/Expanded HTML preview .*256 MiB/.test(e.message));
 }finally{await f.close();}
});
test('snapshot ownership, offsets, prior cancellation and retirement are enforced',async()=>{
 const f=await fixture();try{
  await writeFile(join(f.root,'page.html'),'<p>owned</p>');await writeFile(join(f.root,'other.html'),'<p>other</p>');
  const snapshot=await f.create();await assert.rejects(f.call('other.html',{action:'read',snapshotId:snapshot.snapshotId,offset:0}),/expired/);await assert.rejects(f.call('page.html',{action:'read',snapshotId:snapshot.snapshotId,offset:1}),/offset/);
  await f.call('page.html',{action:'cancel',requestId:'prior'});await assert.rejects(f.call('page.html',{action:'create',requestId:'prior'}),/cancelled/);
  f.service.files.retire(f.workspaceId);await assert.rejects(f.call('page.html',{action:'validate',snapshotId:snapshot.snapshotId}),/expired/);
 }finally{await f.close();}
});
test('packaging cancellation and depth bounds work inside dependency reads',async()=>{
 const previews=new HtmlPreviews(),controller=new AbortController();let reads=0;
 const files={key:'one',read:async(path:string)=>{if(++reads===3)controller.abort();return {bytes:Buffer.from(path==='page.html'?'<link rel="stylesheet" href="0.css">':`@import "${Number(path.split('.')[0])+1}.css";`),version:'v'};},stat:async()=> 'v'};
 try{await assert.rejects(buildHtml(files,'page.html',controller.signal),/cancelled/);reads=0;const result=await buildHtml({...files,read:async(path:string)=>({bytes:Buffer.from(path==='page.html'?'<link rel="stylesheet" href="0.css">':`@import "${Number(path.split('.')[0])+1}.css";`),version:'v'})},'page.html',new AbortController().signal);assert.ok(result.warnings.some(w=>w.includes('depth')));assert.equal(result.versions.size,9);}finally{previews.close();}
});
test('native files use the host Workspace root, refuse symlinks/internal files and detect a changed root',async()=>{
 const root=await mkdtemp(join(tmpdir(),'wb-native-html-'));let directory=root;const host:any={run:async(fn:any)=>fn({workspaces:{ref:()=>({refresh:async()=>({workspaceDirectory:directory})})}})};
 try{
  await writeFile(join(root,'page.html'),'<p>native</p>');await symlink(join(root,'page.html'),join(root,'link.html'));await mkdir(join(root,'.git'));await writeFile(join(root,'.git','config'),'secret');
  const selected=await nativeHtmlFiles(host,'session','page.html');assert.match((await selected.files.read(selected.path,HTML_SOURCE_BYTES)).bytes.toString(),/native/);await assert.rejects(selected.files.read('link.html',100),/symbolic/);await assert.rejects(selected.files.read('.git/config',100),/Internal/);await assert.rejects(nativeHtmlFiles(host,'session','../outside.html'),/outside/);
  const previews=new HtmlPreviews();try{const snapshot=await previews.request(selected.files,selected.path,{action:'create',requestId:'native'}) as HtmlSnapshot;directory=join(root,'different');await mkdir(directory);const next=await nativeHtmlFiles(host,'session','page.html');await assert.rejects(previews.request(next.files,next.path,{action:'validate',snapshotId:snapshot.snapshotId}),/expired/);}finally{previews.close();}
 }finally{await rm(root,{recursive:true,force:true});}
});

async function managedFixture(){
 const f=await fixture();
 execFileSync('git',['-C',f.repo,'-c','user.name=HTML Fixture','-c','user.email=html@example.invalid','commit','--allow-empty','-qm','base']);
 const workspace:any=await f.service.workspaces.create({name:'deploy-dingtalk-cards',repositories:['repo']});
 const root=workspace.treePath as string,design=join(root,'.workspace','design');await mkdir(join(design,'css'),{recursive:true});
 await writeFile(join(design,'dingtalk-card-proposals.html'),'<link rel="stylesheet" href="css/page.css"><script src="page.js"></script><p>notify 页面设计稿</p>');
 await writeFile(join(design,'css/page.css'),'p{color:rgb(12,34,56)}');await writeFile(join(design,'page.js'),'document.body.dataset.ready="yes";');
 await mkdir(join(root,'.workspace','private'));await writeFile(join(root,'.workspace','private','secret.js'),'PRIVATE_MUST_NOT_APPEAR');
 const locate=(directory:string,path:string)=>locateHtmlWorkspace(f.service.files.roots,directory,path);
 return {...f,workspace,managedRoot:root,design,locate};
}
test('HTML content in a registered managed .workspace/design tree is readable from both the project and native worktree roots',async()=>{
 const f=await managedFixture(),previews=new HtmlPreviews();let directory=f.root;
 const host:any={run:async(fn:any)=>fn({workspaces:{ref:()=>({refresh:async()=>({workspaceDirectory:directory})})}})};
 try{
  const path='.workspace/design/dingtalk-card-proposals.html',full=join(f.managedRoot,path);
  const selected=await nativeHtmlFiles(host,'native',full,f.locate);assert.equal(selected.path,path);
  const snapshot=await previews.request(selected.files,selected.path,{action:'create',requestId:'project-root'}) as HtmlSnapshot;
  assert.deepEqual(snapshot.warnings,[]);
  const data=await previews.request(selected.files,selected.path,{action:'read',snapshotId:snapshot.snapshotId,offset:0});
  assert.ok(data.data);
  assert.ok(Buffer.from(data.data,'base64').toString().includes('notify 页面设计稿'));
  directory=f.managedRoot;const direct=await nativeHtmlFiles(host,'native',path,f.locate);
  assert.match((await direct.files.read(path,HTML_SOURCE_BYTES)).bytes.toString(),/notify/);
  const context=await f.service.files.roots.context(f.workspace.id);
  const inWorkbench=await f.service.handle('html.preview',{workspaceId:f.workspace.id,instance:context.instance,path,operation:{action:'create',requestId:'workbench-tree'}}) as HtmlSnapshot;
  assert.deepEqual(inWorkbench.warnings,[]);
  assert.equal(f.service.files.roots.metadata(context,path),true,'content preview does not remove existing write protection');
  await assert.rejects(f.service.files.roots.path(context,path,{mutate:true}),e=>(e as any).code==='path_protected');
  for(const protectedPath of ['.workspace/manifest.json','.workspace/private/secret.js','repo/.git','.paseo/config.json','.workbench-transfer-temp/payload.js']){
    await assert.rejects(direct.files.read(protectedPath,1000),e=>(e as any).code==='path_protected',protectedPath);
    assert.equal(f.service.files.roots.previewMetadata(context,protectedPath),true,protectedPath);
  }
 }finally{previews.close();await f.close();}
});
test('native HTML cannot borrow an unregistered tree or broaden a repository session to a sibling Workspace',async()=>{
 const f=await managedFixture();let directory=f.managedRoot;
 const host:any={run:async(fn:any)=>fn({workspaces:{ref:()=>({refresh:async()=>({workspaceDirectory:directory})})}})};
 try{
  const fake=join(f.service.config.treesRoot,'not-registered');await mkdir(fake);await writeFile(join(fake,'page.html'),'<p>unregistered</p>');
  directory=f.root;const unregistered=await nativeHtmlFiles(host,'native',join(fake,'page.html'),f.locate);
  await assert.rejects(unregistered.files.read(unregistered.path,1000),e=>(e as any).code==='path_protected');
  directory=join(f.managedRoot,'repo');await writeFile(join(directory,'page.htm'),'<p>repository-only</p>');
  const narrow=await nativeHtmlFiles(host,'native','page.htm',f.locate);assert.match((await narrow.files.read(narrow.path,1000)).bytes.toString(),/repository-only/);
  await assert.rejects(nativeHtmlFiles(host,'native',join(f.design,'dingtalk-card-proposals.html'),f.locate),e=>(e as any).code==='path_outside_root');
  await assert.rejects(narrow.files.read('../.workspace/design/dingtalk-card-proposals.html',1000));
  await symlink(f.design,join(directory,'design-alias'));await assert.rejects(narrow.files.read('design-alias/dingtalk-card-proposals.html',1000),/symbolic/);
 }finally{await f.close();}
});
test('preview snapshots retain managed instance identity and cannot embed private metadata as a linked script',async()=>{
 const f=await managedFixture(),previews=new HtmlPreviews();const directory=f.root;
 const host:any={run:async(fn:any)=>fn({workspaces:{ref:()=>({refresh:async()=>({workspaceDirectory:directory})})}})};
 try{
  const path=join(f.design,'dingtalk-card-proposals.html');
  await writeFile(path,'<p>public report</p><script src="../private/secret.js"></script><script src="../manifest.json"></script>');
  const first=await nativeHtmlFiles(host,'native',path,f.locate),snapshot=await previews.request(first.files,first.path,{action:'create',requestId:'instance'}) as HtmlSnapshot;
  assert.equal(snapshot.warnings.length,2);
  const data=await previews.request(first.files,first.path,{action:'read',snapshotId:snapshot.snapshotId,offset:0});assert.ok(data.data);assert.equal(Buffer.from(data.data,'base64').toString().includes('PRIVATE_MUST_NOT_APPEAR'),false);
  const replacement={...f.workspace,instanceId:'replacement-instance'};f.service.workspaces.records.save(replacement);
  const second=await nativeHtmlFiles(host,'native',path,f.locate);assert.notEqual(second.files.key,first.files.key);
  await assert.rejects(previews.request(second.files,second.path,{action:'validate',snapshotId:snapshot.snapshotId}),e=>(e as any).code==='html_preview_expired');
 }finally{previews.close();await f.close();}
});

test('idle snapshot expiry releases ownership and closing cancels an in-flight create',async()=>{
 const previews=new HtmlPreviews();let now=Date.now();const original=Date.now;Date.now=()=>now;
 const files={key:'expiry',read:async()=>({bytes:Buffer.from('<p>expire</p>'),version:'v1'}),stat:async()=> 'v1'};
 try{const snapshot=await previews.request(files,'page.html',{action:'create',requestId:'idle'}) as HtmlSnapshot;now+=5*60_000+1;await assert.rejects(previews.request(files,'page.html',{action:'read',snapshotId:snapshot.snapshotId,offset:0}),/expired/);
  let release!:(value:{bytes:Buffer;version:string})=>void;const pending=previews.request({...files,read:()=>new Promise(r=>{release=r;})},'page.html',{action:'create',requestId:'pending'});previews.close();release({bytes:Buffer.from('<p>late</p>'),version:'v1'});await assert.rejects(pending,/cancelled/);
 }finally{Date.now=original;previews.close();}
});

test('dynamic raster images are authorized against the snapshot, checked by signature and revalidated',async()=>{
 const f=await fixture();
 try{
  const path='output/review.html';
  await mkdir(join(f.root,'output'));
  await mkdir(join(f.root,'after'));
  await writeFile(join(f.root,path),'<script>new Image().src="../after/"+location.hash+".png"</script>');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP9sAAAAASUVORK5CYII=','base64');
  const original=join(f.root,'after','screen.png');
  await writeFile(original,png);
  await writeFile(join(f.root,'after','fake.png'),'not an image');
  await writeFile(join(f.root,'after','other.jpg'),png);
  await symlink(original,join(f.root,'after','alias.png'));
  const url='../after/screen.png?v=1';
  const noImages=await f.create(path);
  assert.equal(noImages.imageChannel,undefined);
  await assert.rejects(f.call(path,{action:'image',snapshotId:noImages.snapshotId,url,offset:0}),{code:'html_image_unavailable'});
  await f.call(path,{action:'release',snapshotId:noImages.snapshotId});
  const snapshot=await f.call(path,{action:'create',requestId:'runtime',images:true}) as HtmlSnapshot;
  const image=(url:string,offset=0,version?:string)=>f.call(path,{action:'image',url,offset,version,snapshotId:snapshot.snapshotId});
  assert.ok(snapshot.imageChannel);
  const html=await f.content(path,snapshot);
  assert.ok(html.includes(snapshot.imageChannel)&&!html.includes(snapshot.snapshotId));
  assert.ok(html.indexOf('Content-Security-Policy')<html.indexOf('new MessageChannel()'));
  const data=await image(url);
  assert.deepEqual(Buffer.from(data.data,'base64'),png);
  for(const blocked of ['../after/fake.png','../after/other.jpg','../after/alias.png','../.git/internal.png','../.paseo/config.png','../../escape.png','..%2f..%2fsecret.png','file:///etc/pic.png','https://example.com/pic.png','//site/image.png','%2Ffile.png','../after/file.svg','../after/file.js']){
    await assert.rejects(image(blocked),blocked);
  }
  await assert.rejects(image(url,1));
  await assert.rejects(f.call('elsewhere.html',{action:'image',url,offset:0,snapshotId:snapshot.snapshotId}),{code:'html_preview_expired'});
  await writeFile(original,Buffer.concat([png,png]));
  await assert.rejects(f.call(path,{action:'validate',snapshotId:snapshot.snapshotId}),{code:'file_source_changed'});
  await assert.rejects(image(url),{code:'html_preview_expired'});
 }finally{await f.close();}
});

test('an owner hint binds the active managed HTML to its own instance and never broadens a native session',async()=>{
 const f=await managedFixture();
 try{
  const file=join(f.design,'dingtalk-card-proposals.html');
  const locate=(path:string)=>f.service.handle('html.locate',{owner:true,path});
  const {owner}=await locate(file);
  assert.equal(owner.workspaceId,f.workspace.id);
  assert.equal(owner.path,'.workspace/design/dingtalk-card-proposals.html');
  assert.equal(owner.instance,(await f.service.files.roots.context(f.workspace.id)).instance);
  await assert.rejects(f.locate(f.repo,file),{code:'path_outside_root'});
  await symlink(file,join(f.design,'alias.html'));
  for(const path of [join(f.root,'page.html'),join(f.design,'alias.html'),join(f.managedRoot,'.workspace/private/test.html'),join(f.managedRoot,'repo/.git/page.html'),join(f.design,'page.js')]){
   assert.equal((await locate(path)).owner,null);
  }
  const host:any={run:(fn:any)=>fn({workspaces:{ref:()=>({refresh:async()=>({workspaceDirectory:f.repo})})}})};
  await assert.rejects(nativeHtmlFiles(host,'other',file,f.locate),{code:'path_outside_root'});
  const next={...f.workspace,instanceId:'new-owner-instance'};f.service.workspaces.records.save(next);
  await assert.rejects(f.service.handle('html.preview',{...owner,operation:{action:'create',requestId:'stale-owner'}}),{code:'workspace_instance_changed'});
 }finally{await f.close();}
});
