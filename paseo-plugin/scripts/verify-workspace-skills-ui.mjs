/** Actual plugin in the existing isolated-home harness. Service/Agent responses are fixtures. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { digest } from '../server/session-state.ts';
import { createInterface } from 'node:readline';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, existsSync, readdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { DaemonClient } from '@getpaseo/client/internal/daemon-client';
import { createPaseoApi } from '@getpaseo/client';
import WebSocket from 'ws';
import { openIsolatedWorkbench } from './ui-project-selection.mjs';
import { startArchiveFixture } from '../tests/helpers/archive-service.ts';
const plugin=resolve(import.meta.dirname,'..'),output=process.env.WORKBENCH_VERIFY_OUTPUT||mkdtempSync(join(tmpdir(),'wb-skills-ui-'));
mkdirSync(output,{recursive:true});
const archive=await startArchiveFixture();let submits=0,writes=0,dropWrite=false,mismatchVersion=false;const receipts=new Map();
const sample=readFileSync(join(plugin,'tests/fixtures/dingtalk-doc-attachments/plant_sample.py'));
const sampleDigest=createHash('sha256').update(sample).digest('hex');
const centralRequests=[],centralReceipts=new Map();
const fixtureTools=Array.from({length:35},(_,index)=>'fixture.'+index);
Object.assign(archive.state.groups[0],{allowedTools:fixtureTools,topicMode:'collect',mentionReplies:true,replyMode:'restrained'});
let groupWrites=0;
let centralGrant,centralWrites=0,dropCentralWrite=false,dropCentralInstallation=true,centralInstallationPosts=0;
let centralBinding='fixture-opaque-cs-binding',centralRevoked=false;
const sourceEntryOnly=process.env.WORKBENCH_VERIFY_SOURCE_ENTRY_ONLY==='1';
const centralVersion=version=>({
 id:'requirement-ledger',name:'需求登记',version,description:'登记当前项目的需求',
 instructions:'版本 '+version+' 的需求登记说明',toolIds:version==='1.0.0'?['ledger.read','ledger.write']:['ledger.append'],
 adapters:['codex','eino'],revision:2,enabled:true,available:true,
});
const service=createServer(async(req,res)=>{
 const url=req.url||'';
 if(sourceEntryOnly&&req.headers.authorization!=='Bearer '+archive.token){
  res.writeHead(401,{'content-type':'application/json'});res.end(JSON.stringify({error:'fixture_token_expired'}));return;
 }
 if(url.endsWith('/agent/groups')&&req.method!=='GET')groupWrites++;
 if(url==='/v2/archive/agent/tools'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:0,data:{items:[],builtins:[]}}));return;}
 if(url.startsWith('/v2/archive/agent/')){
  centralRequests.push([req.method,url]);
  const reply=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:0,data}));};
  if(req.method==='GET'&&url==='/v2/archive/agent/skills'){
   const {instructions,...current}=centralVersion('2.0.0');
   reply({protocolVersion:1,items:[{...current,versions:['2.0.0','1.0.0'].map(version=>({version,name:'需求登记',toolIds:centralVersion(version).toolIds,adapters:['codex','eino']}))}]});return;
  }
  const version=/^\/v2\/archive\/agent\/skills\/requirement-ledger\/versions\/(1\.0\.0|2\.0\.0)$/.exec(url)?.[1];
  if(req.method==='GET'&&version){reply(centralVersion(mismatchVersion?'2.0.0':version));return;}
  assert.equal(req.headers.authorization,'Bearer '+archive.token);
  assert.equal(req.headers['x-workbench-gateway-key'],undefined);
  const toolProjection=version=>centralVersion(version).toolIds.map(id=>({
   id,name:id,description:id,version:'1',revision:1,readOnly:id.endsWith('.read'),effect:id.endsWith('.read')?'read':'write',inputSchema:{type:'object'},
  }));
  const route='/v2/archive/agent/skills/requirement-ledger/';
  if(req.method==='GET'&&url.startsWith(route+'installation-preview?')){
   const query=new URL(url,'http://fixture').searchParams,version=query.get('version');
   return reply({skillId:'requirement-ledger',consumerId:query.get('consumerId'),version,available:true,authorityDigest:'digest-'+version,
    revision:centralGrant?.revision??0,tools:toolProjection(version),resources:[{bindingName:'需求台账',sourceAccountId:'fixture-account',targetId:'fixture-table'}]});
  }
  if(req.method==='GET'&&url.startsWith(route+'installations?')){
   if(centralGrant)return reply(centralGrant);
   res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:404,message:'agent_skill_installation_missing'}));return;
  }
  if(req.method==='POST'&&url.startsWith(route)){
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   const input=JSON.parse(Buffer.concat(chunks));
   assert.match(input.consumerId,/^workbench:[a-f0-9]{64}$/);
   assert.ok(input.requestId);
   for(const key of ['sourceId','sourceAccountId','accountId','token','cwd','projectConfig'])assert.equal(input[key],undefined);
   if(url===route+'installations'){
    assert.equal(input.nativeSessionId,undefined);
    assert.equal(input.revision,centralGrant?.revision??0);
    if(input.enabled)assert.equal(input.authorityDigest,'digest-'+input.version);
    centralGrant={available:input.enabled,authorityDigest:input.authorityDigest,installationId:'fixture-installation',revision:input.revision+1,consumerId:input.consumerId,skillId:'requirement-ledger',
     version:input.version,enabled:input.enabled,tools:toolProjection(input.version),resources:[{name:'Fixture ledger'}]};
    centralInstallationPosts++;
    if(dropCentralInstallation){dropCentralInstallation=false;req.socket.destroy();return;}
    return reply(centralGrant);
   }
   assert.match(input.nativeSessionId,/^[a-f0-9-]{36}$/);
   assert.equal(input.version,centralGrant.version);
   assert.equal(centralGrant.enabled,true);
   if(url===route+'resolve')return reply({...centralGrant,binding:centralBinding,nativeSessionId:input.nativeSessionId,
    installationRevision:centralGrant.revision,expiresAt:Date.now()+60_000});
   if(url===route+'invoke'){
    if(centralRevoked){
     res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:403,message:'agent_skill_revoked'}));return;
    }
    assert.equal(input.binding,centralBinding);
    assert.ok(centralGrant.tools.some(tool=>tool.id===input.toolId));
    const readOnly=input.toolId.endsWith('.read');
    const result={requestId:input.requestId,runId:'fixture-run',state:readOnly?'complete':'waiting',
     submissionState:'submitted',awaitingReview:!readOnly,result:readOnly?{rows:1}:{published:false},execution:{}};
    if(!readOnly){
     centralWrites++;
     centralReceipts.set(input.requestId,result);
     if(dropCentralWrite){req.socket.destroy();return;}
    }
    return reply(result);
   }
  }
  if(req.method==='GET'&&url.startsWith(route+'invocations/')){
   const request=new URL(url,'http://fixture');
   assert.equal(request.searchParams.get('binding'),centralBinding);
   assert.equal(request.searchParams.get('consumerId'),centralGrant.consumerId);
   const receipt=centralReceipts.get(request.pathname.split('/').at(-1));
   if(receipt)return reply(receipt);
   res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:404,message:'agent_skill_invocation_missing'}));return;
  }
  res.statusCode=404;res.end('unknown fixture central route');return;
 }
 if(/\/sources$/.test(url)){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:0,data:{items:[{id:'dingtalk:fixture',provider:'dingtalk',name:'示例钉钉账号',enabled:true,status:{authenticated:true,identity:{profile:'fixture-account'}}}]}}));return;}
 if(url.includes('/dingtalk/')){
  if(url.endsWith('/capabilities')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:0,data:{sourceId:'dingtalk:fixture',sourceAccountId:'fixture-account',available:true,writeOperations:['documents.create','documents.append','documents.update','files.upload','documents.attach'].map(operation=>({operation,readOnly:false})),operations:['documents.inspect','documents.fetch','documents.access_info'].map(operation=>({operation,readOnly:true,inputSchema:{type:'object'}}))}}));return;}
  if(url.endsWith('/read')){let raw='';for await(const chunk of req)raw+=chunk;const input=JSON.parse(raw);assert.equal(input.sourceAccountId,'fixture-account');res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:0,data:{sourceId:'dingtalk:fixture',sourceAccountId:'fixture-account',nodeId:'fixture-node',...(input.operation==='documents.access_info'?{state:'access_info',requestable:true,availableRoles:[{roleId:'READER'}],approvers:[{userId:'fixture-owner',name:'示例审批人',canNotify:true}]}:{state:'permission_required',readable:false,nextAction:'inspect_access',diagnostic:{code:'document_permission_denied'}})}}));return;}
  if(url.endsWith('/write')){let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);writes++;const receipt={id:'fixture-write-'+writes,libraryId:'default',sourceId:'dingtalk:fixture',sourceAccountId:'fixture-account',requestId:body.requestId,url:body.url,operation:body.operation,request:body,state:'verified',result:{nodeId:'fixture-node',url:'https://alidocs.dingtalk.com/i/nodes/fixture-node',verified:true}};
   if(body.operation==='documents.attach'){
    assert.equal(body.url,receipt.result.url);
    assert.deepEqual(body.input,{fileId:'fixture-script'});
    Object.assign(receipt.result,{fileName:'plant_sample.py',blockId:'fixture-block',resourceId:'fixture-resource',clientVisibility:'unknown',
      verification:{verified:true,source:'dws_media_download',bytes:sample.length,sha256:sampleDigest}});
   }
   receipts.set(body.requestId,receipt);if(dropWrite){req.socket.destroy();return;}res.setHeader('content-type','application/json');res.end(JSON.stringify({code:0,data:receipt}));return;}
  if(url.includes('/writes?')){const query=new URL(url,'http://fixture'),receipt=receipts.get(query.searchParams.get('requestId'));res.setHeader('content-type','application/json');res.end(JSON.stringify({code:0,data:receipt}));return;}
  if(url.endsWith('/files')){const chunks=[];for await(const chunk of req)chunks.push(chunk);if(Buffer.concat(chunks).includes(sample)){
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({code:0,data:{id:'fixture-script',name:'plant_sample.py',bytes:sample.length,sha256:sampleDigest}}));return;
   }
   assert.ok(Buffer.concat(chunks).includes(Buffer.from([0x50,0x4b,0,1,255])));res.setHeader('content-type','application/json');res.end(JSON.stringify({code:0,data:{id:'fixture-staged',bytes:5,sha256:(await import('node:crypto')).createHash('sha256').update(Buffer.from([0x50,0x4b,0,1,255])).digest('hex')}}));return;}
  if(url.endsWith('/access-requests'))submits++;
  res.statusCode=400;res.end('no mutations in UI verification');return;
 }
 const result=await fetch(archive.url+url,{method:req.method,headers:{authorization:'Bearer '+archive.token}});res.writeHead(result.status,Object.fromEntries(result.headers));res.end(Buffer.from(await result.arrayBuffer()));
});
await new Promise(resolve=>service.listen(0,'127.0.0.1',resolve));
const endpoint='http://127.0.0.1:'+service.address().port;
const host=spawn(process.execPath,[join(plugin,'scripts/verify-live.mjs')],{env:{...process.env,WORKBENCH_LIVE_UI:'1',WORKBENCH_LIVE_SKILLS_ONLY:'1',WORKBENCH_LIVE_TOPICS:'1',WORKBENCH_VERIFY_OUTPUT:output},stdio:['ignore','pipe','pipe']});
let logs='',browser,client,ui,page;const exited=new Promise(resolve=>host.once('exit',resolve));host.stderr.on('data',bytes=>logs+=bytes);
const ready=new Promise((yes,no)=>{const timer=setTimeout(()=>no(Error('isolated host timeout')),180000);createInterface({input:host.stdout}).on('line',line=>{logs+=line+'\n';try{const data=JSON.parse(line);if(data.kind==='ui-ready'){clearTimeout(timer);yes(data);}}catch{}});void exited.then(code=>{clearTimeout(timer);no(Error('isolated host exited '+code));});});
const report={output,kind:'actual-isolated-host-project-dingtalk-ui',browser:'Playwright; Browser plugin not available',checks:[],pageErrors:[],console:[],screenshots:[]};
const check=value=>{report.checks.push(value);console.log(JSON.stringify({check:value}));};
function executable(){if(existsSync(chromium.executablePath()))return chromium.executablePath();const root=join(homedir(),'Library/Caches/ms-playwright');for(const name of readdirSync(root).filter(name=>name.startsWith('chromium_headless_shell-')).sort().reverse()){const path=join(root,name,'chrome-headless-shell-mac-arm64/chrome-headless-shell');if(existsSync(path))return path;}throw Error('Playwright executable unavailable');}
try{
 ui=await ready;assert.match(ui.project,/^\/(?:private\/)?tmp\/wb-live-[^/]+\/a$/);report.url=ui.url;
 client=new DaemonClient({url:ui.url.replace('http:','ws:')+'/ws',clientId:'skills-ui-verification',clientType:'mcp',reconnect:{enabled:false},webSocketFactory:(url,options)=>new WebSocket(url,options?.protocols,{headers:options?.headers})});await client.connect();
 const projectConfig=join(ui.project,'project.json'),rpc=(name,input)=>client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.'+name,{projectConfig,...input});
 await rpc('communications-connection',{extensionId:'project-communications',action:'configure',revision:1,connection:{endpoint,projectId:'fixture',libraryId:'default'},token:sourceEntryOnly?'expired-fixture-token':archive.token});
 const api=createPaseoApi(client);
 let targetA;
 if(!sourceEntryOnly){
  const created=await rpc('workspace-create',{name:'skills-ui-a',repositories:['one']});assert.ok(created.ok,JSON.stringify(created));
  targetA=(await rpc('workspace-skills',{action:'targets'})).targets.find(item=>item.workspaceId==='skills-ui-a');assert.ok(targetA);
  await api.agents.create({cwd:targetA.cwd,config:{provider:'codex/recovery-fixture'},title:'配置前会话'});
 }
 browser=await chromium.launch({headless:true,executablePath:executable()});page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(15000);page.on('pageerror',error=>report.pageErrors.push(error.message));page.on('console',message=>{if(['error','warning'].includes(message.type()))report.console.push(message.text());});
 await openIsolatedWorkbench(page,ui.url,'a');report.title=await page.title();assert.ok(report.title);assert.ok((await page.locator('body').innerText()).length>100);
 await page.getByRole('tab',{name:/^(工具与技能|Tools & Skills)$/}).filter({visible:true}).first().click();
 const panel=page.getByTestId('tools-and-skills-page');
 if(sourceEntryOnly){
   await panel.getByRole('tab',{name:'MCP',exact:true}).click();
   await panel.getByRole('button',{name:'检测连接',exact:true}).click();
   await panel.getByText('fixture_token_expired',{exact:true}).waitFor();
   await panel.getByRole('button',{name:'管理来源',exact:true}).click();
   const dialog=page.getByTestId('communications-settings-dialog');
   await dialog.getByPlaceholder('搜索群').waitFor();
   await dialog.getByRole('button',{name:'连接',exact:true}).click();
   const serviceAddress=dialog.getByTestId('communications-service-endpoint');
   await serviceAddress.waitFor();
   await serviceAddress.fill('http://172.22.4.8:45678/prefix');
   const warning=dialog.getByText(/HTTP 会明文传输令牌和资料/);
   await warning.waitFor();
   await serviceAddress.fill(endpoint);
   await warning.waitFor({state:'hidden'});
   check('existing service address field warns about plaintext LAN HTTP without saving or sending a request');
   await dialog.getByTestId('topics-library').waitFor();
   await dialog.getByRole('button',{name:/^(启用|停用)话题$/}).waitFor();
   await page.screenshot({path:join(output,'mcp-source-management.png')});
   report.screenshots.push(join(output,'mcp-source-management.png'));
   await dialog.getByTestId('communications-service-token').fill(archive.token);
   await dialog.getByRole('button',{name:'保存',exact:true}).click();
   await dialog.getByPlaceholder('搜索群').waitFor();
   await dialog.getByRole('button',{name:'完成',exact:true}).click();
   await dialog.waitFor({state:'hidden'});
   await panel.getByRole('button',{name:'管理来源',exact:true}).waitFor();
   await panel.getByRole('button',{name:'检测连接',exact:true}).click();
   await panel.getByText('连接正常',{exact:true}).waitFor();
   check('MCP source management opens followed groups and repairs an expired credential via the existing connection dialog');
 }else{
 const local=panel.getByTestId('project-skill-lanhu-mcp');
 const localRoot=join(ui.project,'.agents/skills/lanhu-mcp');
 const skills=page.getByTestId('workspace-skills-panel');
 const ding=skills.getByTestId('project-skill-dingtalk-resources');
 await local.getByRole('button',{name:'安装',exact:true}).click();
 await local.getByText('已启用',{exact:true}).waitFor();
 assert.equal(await panel.getByText('管理工作区',{exact:true}).count(),0);
 assert.equal(await panel.getByRole('textbox',{name:'搜索工作区或目录'}).count(),0);
 assert.ok(existsSync(join(localRoot,'scripts/call.mjs')));
 assert.ok(!existsSync(join(targetA.cwd,'.agents')));
 await page.screenshot({path:join(output,'project-skill.png')});
 check('Lanhu installs once under the non-Git project root without configuring DingTalk');
 await ding.getByRole('button',{name:'安装',exact:true}).click();
 await ding.getByText('已启用',{exact:true}).waitFor();
 await ding.getByText('已有会话重新打开后生效。',{exact:true}).waitFor();
 assert.equal(await page.getByTestId('skills-folder').count(),0);
 assert.equal(await page.getByTestId('communications-service-token').count(),0);
 const library=page.getByTestId('communications-skills-library');
 await library.getByText('未安装',{exact:true}).waitFor();
 await library.getByRole('button',{name:'查看',exact:true}).click();
 await library.getByText('ledger.append',{exact:true}).waitFor();
 await library.getByRole('button',{name:'1.0.0',exact:true}).click();
 await library.getByText('ledger.read',{exact:true}).waitFor();
 assert.equal(await library.getByText('ledger.append',{exact:true}).count(),0);
 mismatchVersion=true;
 await assert.rejects(rpc('communications-skills',{action:'detail',connectionRevision:2,id:'requirement-ledger',version:'1.0.0'}),/skill_version_mismatch/);
 mismatchVersion=false;
 await library.getByRole('button',{name:'安装到区域',exact:true}).click();
 await library.getByText('区域已安装 1.0.0',{exact:true}).waitFor();
 const savedSkill=(await rpc('communications-skills',{action:'list',connectionRevision:2})).selections.items[0];
 assert.deepEqual(savedSkill,{id:'requirement-ledger',version:'1.0.0',name:'需求登记',installed:true});
 assert.equal(centralInstallationPosts,1);
 const centralId=readdirSync(join(ui.project,'.agents/skills')).find(name=>name.startsWith('communications-'));
 assert.ok(centralId);
 const centralRoot=join(ui.project,'.agents/skills',centralId);
 const packagedInstructions=readFileSync(join(centralRoot,'SKILL.md'),'utf8');
 assert.match(packagedInstructions,/版本 1.0.0/);
 assert.ok(!packagedInstructions.includes(archive.token)&&!packagedInstructions.includes(centralBinding));
 check('central inventory installs the selected historical version and the shared root package contains no credentials');

 check('primary Tools & Skills tab uses the existing Communications connection and installs once at area scope');
 await skills.getByRole('button',{name:'区域设置',exact:true}).click();
 await skills.getByRole('textbox',{name:'默认文件夹链接'}).fill('https://alidocs.dingtalk.com/i/nodes/folder');
 await skills.getByRole('switch',{name:'允许此区域直接写入'}).click();
 await skills.getByRole('button',{name:'保存区域设置',exact:true}).click();
 await skills.getByText(/fixture-account · 允许直接写入/).waitFor();
 check('regional writes explicitly enabled through settings and default folder saved');
 const createdB=await rpc('workspace-create',{name:'skills-ui-b',repositories:['one']});assert.ok(createdB.ok,JSON.stringify(createdB));
 const targets=(await rpc('workspace-skills',{action:'targets'})).targets,target=targets.find(item=>item.workspaceId==='skills-ui-b');assert.ok(target);assert.equal(existsSync(join(target.cwd,'.agents/skills/dingtalk-resources/SKILL.md')),false);
 const agent=await api.agents.create({cwd:target.cwd,config:{provider:'codex/recovery-fixture',featureValues:{plan_mode:false}},title:'新工作区会话'});report.agentId=agent.id;
 const skillRoot=join(ui.project,'.agents/skills/dingtalk-resources');assert.ok(existsSync(join(skillRoot,'SKILL.md')));assert.equal(existsSync(join(target.cwd,'.agents')),false);
 const protocolRoot=join(dirname(ui.project),'codex-protocol'),launch=readdirSync(protocolRoot).filter(name=>name.endsWith('.json')).map(name=>JSON.parse(readFileSync(join(protocolRoot,name),'utf8'))).find(thread=>thread.cwd===target.cwd);
 assert.ok(launch?.skillInstructions?.includes(join(skillRoot,'SKILL.md')),JSON.stringify({launch,expected:skillRoot}));
 assert.ok(launch.skillInstructions.includes(join(localRoot,'SKILL.md')));
 assert.ok(launch.skillInstructions.includes('documents.attach'));
 assert.match(readFileSync(join(skillRoot,'SKILL.md'),'utf8'),/documents\.attach/);
 assert.match(readFileSync(join(skillRoot,'references/resources.md'),'utf8'),/dws_media_download/);
 await local.getByRole('button',{name:'停用',exact:true}).click();
 await local.getByText('未启用',{exact:true}).waitFor();
 assert.ok(!existsSync(join(localRoot,'SKILL.md')));
 assert.ok(existsSync(join(skillRoot,'SKILL.md')));
 check('new child session sees shared Lanhu instructions and disabling Lanhu leaves DingTalk enabled');
 assert.ok(launch.skillInstructions.includes('实际工作目录'));assert.ok(launch.skillInstructions.includes(join(centralRoot,'SKILL.md')));assert.equal(existsSync(join(targetA.cwd,'.agents')),false);
 const checked=await rpc('workspace-skills',{action:'project.status'});assert.ok(checked.project.workspaces.find(item=>item.target.cwd===target.cwd).sessions.find(item=>item.agentId===agent.id).binding);
 check('actual provider launch receives canonical Skill path; old and newly created independent Git Workspaces have no .agents copies');
 const project=JSON.parse(readFileSync(projectConfig,'utf8')),stateRoot=resolve(dirname(projectConfig),project.stateRoot),token=JSON.parse(readFileSync(join(stateRoot,'orchestration',digest('session:'+agent.id)+'.json'),'utf8')).token;
 const gateway=JSON.parse(readFileSync(join(dirname(ui.project),'paseo','workspace-workbench','gateway.json'),'utf8'));
 const gatewayConfig={url:'http://127.0.0.1:'+gateway.port+'/mcp',headers:{Authorization:'Bearer '+token,'X-Workbench-Gateway-Key':gateway.key,'X-Workbench-Project':projectConfig,'X-Workbench-Role':'interactive'}};
 const caller=async(action,input={})=>JSON.parse((await promisify(execFile)(process.execPath,[join(skillRoot,'scripts/call.mjs'),JSON.stringify({action,input})],{cwd:target.cwd,env:{...process.env,WORKBENCH_SKILL_GATEWAY:JSON.stringify(gatewayConfig)},timeout:20000})).stdout);
 const callCentral=async(action,input={})=>JSON.parse((await promisify(execFile)(process.execPath,[join(centralRoot,'scripts/call.mjs'),JSON.stringify({packageId:centralId,action,input})],{cwd:target.cwd,env:{...process.env,WORKBENCH_SKILL_GATEWAY:JSON.stringify(gatewayConfig)},timeout:20000})).stdout);
 const resolved=await callCentral('central.resolve');
 assert.equal(resolved.result.version,'1.0.0');
 assert.deepEqual(resolved.result.tools.map(tool=>tool.id),['ledger.read','ledger.write']);
 assert.equal(resolved.result.binding,undefined);
 assert.equal((await callCentral('central.invoke',{toolId:'ledger.read',arguments:{},requestId:'central-ui-read'})).result.result.rows,1);
 const centralWrite={toolId:'ledger.write',arguments:{text:'fixture'},requestId:'central-ui-write'};
 dropCentralWrite=true;
 assert.equal((await callCentral('central.invoke',centralWrite)).result.state,'uncertain');
 assert.equal(centralWrites,1);
 dropCentralWrite=false;
 centralBinding='fixture-refreshed-cs-binding';
 assert.equal((await callCentral('central.resolve')).result.binding,undefined);
 const invokeFromHost=input=>rpc('skill-call',{token,cwd:target.cwd,packageId:centralId,action:'central.invoke',input});
 const blocked=await invokeFromHost({...centralWrite,requestId:'changed-write-id'});
 assert.deepEqual(blocked,{ok:false,error:{code:'skill_write_pending',requestId:centralWrite.requestId}});
 assert.deepEqual(await invokeFromHost({...centralWrite,arguments:{text:'different'}}),{ok:false,error:{code:'skill_request_id_conflict'}});
 assert.equal(centralWrites,1);
 const centralReceipt=(await callCentral('central.receipt',{requestId:centralWrite.requestId})).result;
 assert.equal(centralReceipt.submissionState,'submitted');
 assert.equal(centralReceipt.awaitingReview,true);
 assert.equal(centralReceipt.result.published,false);
 assert.equal((await callCentral('central.invoke',centralWrite)).result.state,'waiting');
 assert.equal(centralWrites,1);
 assert.deepEqual(await invokeFromHost({...centralWrite,requestId:'draft-is-still-pending'}),blocked);
 centralReceipts.set(centralWrite.requestId,{...centralReceipt,state:'complete',awaitingReview:false,result:{ok:false,isError:true}});
 await callCentral('central.receipt',{requestId:centralWrite.requestId});
 assert.deepEqual(await invokeFromHost({...centralWrite,requestId:'restricted-result-still-pending'}),blocked);
 centralReceipts.set(centralWrite.requestId,{...centralReceipt,state:'complete',awaitingReview:false,result:{ok:true}});
 assert.equal((await callCentral('central.receipt',{requestId:centralWrite.requestId})).result.state,'complete');
 assert.equal((await callCentral('central.invoke',{...centralWrite,requestId:'explicit-after-verification'})).result.state,'waiting');
 assert.equal(centralWrites,2);
 const forged=await rpc('skill-call',{token,cwd:targetA.cwd,packageId:centralId,action:'central.resolve',input:{}});
 assert.deepEqual(forged,{ok:false,error:{code:'skill_session_access_denied'}});
 const planner=await api.agents.create({cwd:target.cwd,config:{provider:'codex/recovery-fixture',featureValues:{plan_mode:true}},title:'规划会话'});
 const plannerToken=JSON.parse(readFileSync(join(stateRoot,'orchestration',digest('session:'+planner.id)+'.json'),'utf8')).token;
 const planCall=(action,input={})=>rpc('skill-call',{token:plannerToken,cwd:target.cwd,packageId:centralId,action,input});
 assert.equal((await planCall('central.resolve')).ok,true);
 assert.deepEqual(await planCall('central.invoke',{...centralWrite,arguments:{text:'different'},requestId:'blocked-plan-write'}),{ok:false,error:{code:'skill_access_requires_execution_mode'}});
 assert.equal(centralWrites,2);
 const resumed=await api.agents.create({cwd:target.cwd,config:{provider:'codex/recovery-fixture',featureValues:{plan_mode:false}},title:'另一个核对会话'});
 const resumeToken=JSON.parse(readFileSync(join(stateRoot,'orchestration',digest('session:'+resumed.id)+'.json'),'utf8')).token;
 const resume=(action,input={})=>rpc('skill-call',{token:resumeToken,cwd:target.cwd,packageId:centralId,action,input});
 await resume('central.resolve');
 assert.equal((await resume('central.invoke',{...centralWrite,requestId:'new-session-id'})).error.code,'skill_write_pending');
 assert.equal((await resume('central.receipt',{requestId:'explicit-after-verification'})).result.awaitingReview,true);
 assert.equal(centralWrites,2);
 centralRevoked=true;
 assert.deepEqual(await invokeFromHost({toolId:'ledger.read',arguments:{},requestId:'after-central-revocation'}),
  {ok:false,error:{code:'agent_skill_revoked'}});
 centralRevoked=false;
 check('lost write recovers by GET with a fresh binding; changed IDs cannot resubmit pending intent, and verification permits an explicit write');
 const gap=await caller('read',{url:'https://alidocs.dingtalk.com/i/nodes/fixture-node',operation:'documents.fetch'});assert.equal(gap.result.state,'permission_required');assert.ok(gap.result.materialId);
 const input={requestId:'ui-write',operation:'documents.append',url:'https://alidocs.dingtalk.com/i/nodes/fixture-node',input:{content:'隔离夹具更新'}};
 dropWrite=true;const unknown=await caller('write',input);assert.equal(unknown.result.state,'unknown');assert.equal(writes,1);dropWrite=false;
 assert.equal((await caller('write',input)).result.state,'unknown');assert.equal(writes,1);assert.equal((await caller('write.receipt',{requestId:'ui-write'})).result.state,'verified');assert.equal(writes,1);
 writeFileSync(join(target.cwd,'fixture.xlsx'),Buffer.from([0x50,0x4b,0,1,255]));const uploaded=await caller('upload',{requestId:'ui-upload',filePath:'fixture.xlsx'});assert.equal(uploaded.result.state,'verified');assert.equal(writes,2);
 check('installed caller uses actual session gateway for bounded reads, lost-write GET recovery without resubmission, and original Excel upload through default destination');
 writeFileSync(join(target.cwd,'plant_sample.py'),sample);
 const attachment=await caller('write',{operation:'documents.attach',url:input.url,requestId:'ui-attach',filePath:'plant_sample.py'});
 assert.equal(attachment.result.state,'verified');
 assert.equal(attachment.result.result.verification.sha256,sampleDigest);
 assert.equal(writes,3);
 check('installed Skill stages a local script and binds the simulated attachment download receipt to the existing document');
 const prepared=await caller('access.prepare',{url:'https://alidocs.dingtalk.com/i/nodes/fixture-node',requestId:'ui-request',role:'READER',approverIds:['fixture-owner'],reason:'核对隔离夹具'});assert.equal(prepared.result.state,'pending');
 await skills.getByRole('button',{name:'刷新技能',exact:true}).click();
 await skills.getByText('审批人 示例审批人',{exact:true}).waitFor();
 await skills.getByRole('button',{name:'允许本次申请',exact:true}).click();
 await skills.getByText('待确认的文档权限申请',{exact:true}).waitFor({state:'detached'});
 assert.equal(submits,0);
 await panel.getByRole('tab',{name:'MCP',exact:true}).click();
 await panel.getByText('网关就绪',{exact:true}).waitFor();
 await panel.getByRole('button',{name:'管理来源',exact:true}).click();
 const groupDialog=page.getByTestId('communications-settings-dialog');
 await groupDialog.getByText('自动收集 · 回复 @ · 工具 35',{exact:true}).waitFor();
 assert.equal(await groupDialog.getByRole('switch',{name:'自动建题'}).count(),0);
 await groupDialog.getByRole('checkbox',{name:'关注 产研反馈群'}).click();
 await groupDialog.getByRole('button',{name:'保存',exact:true}).click();
 await page.waitForTimeout(500);
 if(await groupDialog.isVisible())await groupDialog.getByRole('button',{name:'完成',exact:true}).click();
 const watched=(await rpc('communications-connection',{action:'read',extensionId:'project-communications'})).connection.watchedGroups;
 assert.equal(watched.length,1);assert.equal(groupWrites,0);
 assert.equal((await caller('capabilities')).result.allowWrites,true);
 assert.equal((await callCentral('central.resolve')).result.version,'1.0.0');
 check('35-tool collect+mention stays read-only; local following keeps both active skill bindings');

 const guidance=panel.getByRole('switch',{name:'开发流程引导',exact:true});
 await guidance.click();
 await page.waitForFunction(()=>document.querySelector('[role="switch"][aria-label="开发流程引导"]')?.getAttribute('aria-checked') === 'false');
 await guidance.click();
 await page.waitForFunction(()=>document.querySelector('[role="switch"][aria-label="开发流程引导"]')?.getAttribute('aria-checked') === 'true');
 await page.screenshot({path:join(output,'mcp-desktop.png')});report.screenshots.push(join(output,'mcp-desktop.png'));
 await panel.getByRole('tab',{name:'Skills',exact:true}).click();
 await ding.getByText('已启用',{exact:true}).waitFor();
 await library.getByRole('button',{name:'查看',exact:true}).click();
 await library.getByText('ledger.read',{exact:true}).waitFor();
 await page.screenshot({path:join(output,'skills-desktop.png')});report.screenshots.push(join(output,'skills-desktop.png'));
 await page.setViewportSize({width:390,height:844});
 await skills.getByText('内置技能',{exact:true}).waitFor();
 const bounds=await skills.boundingBox();assert.ok(bounds.x>=0&&bounds.x+bounds.width<=391,JSON.stringify(bounds));
 assert.equal(await panel.evaluate(element=>element.scrollWidth>element.clientWidth+1),false);
 await page.screenshot({path:join(output,'skills-mobile.png')});report.screenshots.push(join(output,'skills-mobile.png'));
 await library.getByRole('button',{name:'2.0.0',exact:true}).click();
 await library.getByText('ledger.append',{exact:true}).waitFor();
 await library.getByRole('button',{name:'更新到此版本',exact:true}).click();
 await library.getByText('区域已安装 2.0.0',{exact:true}).waitFor();
 const outdated=await rpc('skill-call',{token,cwd:target.cwd,packageId:centralId,action:'central.resolve',input:{}});
 assert.deepEqual(outdated,{ok:false,error:{code:'skill_authorization_changed'}});
 await library.getByRole('button',{name:'停用',exact:true}).click();
 await library.getByRole('button',{name:'安装到区域',exact:true}).waitFor();
 assert.equal(centralGrant.enabled,false);
 assert.equal(existsSync(join(centralRoot,'SKILL.md')),false);
 await ding.getByRole('button',{name:'停用',exact:true}).click();
 await ding.getByText('未启用',{exact:true}).waitFor();
 await assert.rejects(caller('capabilities'),error=>/disabled_or_modified/.test(error.stdout||error.message));
 check('Skills and MCP sub-tabs work in the isolated plugin and area disable revokes calls');
 }
 assert.equal(report.pageErrors.length,0,JSON.stringify(report.pageErrors));report.ok=true;
}catch(error){if(page){await page.screenshot({path:join(output,'failure.png')}).catch(()=>{});writeFileSync(join(output,'failure-dom.txt'),await page.locator('body').innerText().catch(()=>''));}throw error;}finally{
 writeFileSync(join(output,'report.json'),JSON.stringify(report,null,2));writeFileSync(join(output,'host.log'),logs);
 await browser?.close();await client?.close();service.closeAllConnections();await new Promise(resolve=>service.close(resolve));await archive.close();
 if(ui)writeFileSync(ui.continueFile,'done');else host.kill('SIGTERM');
 const code=await Promise.race([exited,new Promise(resolve=>{const timer=setTimeout(()=>resolve('timeout'),45000);timer.unref();})]);console.log(JSON.stringify({...report,hostExit:code}));
}
