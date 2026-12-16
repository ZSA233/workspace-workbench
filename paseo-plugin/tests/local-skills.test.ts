import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { localSkillInstructions,manageLocalSkills } from '../server/workspace-skills/local.ts';
import { localSkillsRpc } from '../shared/local-skills.ts';
import { resolveProject } from '../server/projects.ts';
import { registerAgentIntegration } from '../server/agent-integration.ts';
import { SkillInstallations } from '../server/workspace-skills/installations.ts';
import { skillPackage, hostSkillCaller } from '../server/workspace-skills/packages.ts';
import { discoverCodexSkill } from '../server/workspace-skills/discovery.ts';

test('a non-Git project owns one standalone package for existing and new child repos, with the MCP bridge disabled',async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'wb-local-skills-')));
  const previous=process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;
  t.after(()=>{
    if(previous===undefined)delete process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;
    else process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY=previous;
    rmSync(root,{recursive:true,force:true});
  });
  const config=(area:string)=>{
    mkdirSync(join(area,'.workspace-workbench'),{recursive:true});
    const path=join(area,'.workspace-workbench/project.json');
    writeFileSync(path,JSON.stringify({sourceRoot:'..',stateRoot:'state',workspaceRoot:'../workspaces',agent:{bridge:{autoInject:false}}}));
    return path;
  };
  const area=join(root,'main'),projectConfig=config(area),other=config(join(root,'other')),nested=config(join(area,'nested'));
  process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY=join(root,'registry.json');
  writeFileSync(process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY,JSON.stringify({configs:[projectConfig,other,nested]}));
  const repo=(name:string)=>{
    const cwd=join(area,'workspaces',name);
    mkdirSync(cwd,{recursive:true});
    execFileSync('git',['init','-q',cwd]);
    return cwd;
  };
  const a=repo('one');
  const route=resolveProject({projectConfig});
  const store=new SkillInstallations(route.stateRoot);
  const id='lanhu-mcp',base={projectConfig,packageId:id};
  const install={...base,action:'project.install' as const,revision:0};
  const status=async (config=projectConfig)=>(await manageLocalSkills({projectConfig:config,action:'project.list'})).find(row=>row.id===id)!;
  assert.equal(localSkillsRpc.input.safeParse({...install,action:'install',cwd:a}).success,false);
  assert.equal(localSkillsRpc.input.safeParse({...install,cwd:a}).success,false);
  assert.equal((await status()).installed,false);
  assert.deepEqual(localSkillInstructions(route,a),[]);
  await assert.rejects(manageLocalSkills({...install,packageId:'dingtalk-resources'}),/unavailable/);
  assert.deepEqual(skillPackage('dingtalk-resources').files['scripts/call.mjs'],hostSkillCaller());
  await manageLocalSkills(install);
  await assert.rejects(manageLocalSkills(install),/revision_conflict/);
  const row=await status(),b=repo('two');
  assert.equal(row.area,area);
  assert.ok(row.installed);
  assert.equal('targets' in row,false);
  const entry=join(area,'.agents/skills/lanhu-mcp/SKILL.md');
  const script=join(store.location(area,id),'scripts/call.mjs');
  assert.ok(existsSync(entry));
  const discovery=await discoverCodexSkill(area,id);
  if(discovery.detail!=='codex_cli_unavailable')assert.equal(discovery.state,'discovered',JSON.stringify(discovery));
  const hooks=new Map<string,any>();
  const cleanup=registerAgentIntegration({before:(name:string,cb:unknown)=>{hooks.set(name,cb);return ()=>{};},on:()=>()=>{},handle:()=>{}} as any);
  try{
    for(const cwd of [area,a,b]){
      const request={cwd,agentId:'child',purpose:'interactive',env:{},appendSystemPrompt:['keep']};
      const opened=await hooks.get('agent.session_open')({request});
      assert.equal(opened.appendSystemPrompt[0],'keep');
      assert.equal(opened.appendSystemPrompt.filter((line:string)=>line.includes(entry)).length,1);
      assert.equal(opened.env.WORKBENCH_SKILL_GATEWAY,undefined);
      assert.equal(opened.env.WORKBENCH_AGENT_TOKEN,undefined);
      if(cwd!==area)assert.equal(existsSync(join(cwd,'.agents')),false);
    }
  }finally{cleanup();}
  assert.equal((await status(other)).installed,false);
  assert.equal((await status(nested)).installed,false);
  assert.deepEqual(localSkillInstructions(route,join(area,'nested')),[]);
  for(const [action,url,error] of [['lanhu_say','https://lanhuapp.com','lanhu_read_only'],['lanhu_get_pages','https://example.org','lanhu_invalid_url']]){
    const check=spawnSync(process.execPath,[script],{env:{},cwd:b,input:JSON.stringify({action,input:{url}}),encoding:'utf8'});
    assert.equal(check.status,1);
    assert.equal(JSON.parse(check.stderr).error,error);
  }
  writeFileSync(script,'user edit');
  assert.deepEqual(localSkillInstructions(route,a),[]);
  await manageLocalSkills({...base,action:'project.disable',revision:row.revision});
  assert.equal(existsSync(entry),false);
  assert.equal(readFileSync(script,'utf8'),'user edit');
  assert.equal((await status()).modified,true);
  assert.equal((await status()).installed,false);
  assert.deepEqual(localSkillInstructions(route,b),[]);
});

test('standalone caller preserves the selected version, handles SSE and saves private image files',async t=>{
  const {createServer}=await import('node:http');
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const {statSync}=await import('node:fs');
  const root=realpathSync(mkdtempSync(join(tmpdir(),'wb-lanhu-call-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const url='https://lanhuapp.com/web/#/item/project/product?tid=t&pid=p&docId=d&versionId=v1&pageId=p1&image_id=d';
  const invite='https://lanhuapp.com/link/#/invite?sid=Case_23';
  const wrap=(target:string)=>'https://lanhuapp.com/web/?share_redirect='+encodeURIComponent(target)+'#/';
  let resolution={status:'partial_success',resolved_url:wrap(url)};
  const calls:string[]=[];
  const server=createServer(async(req,res)=>{
    assert.equal(req.headers.host,'127.0.0.1:18013');
    assert.equal(req.headers.authorization,undefined);
    if(req.method==='DELETE'){calls.push('delete');res.end();return;}
    let body='';for await(const chunk of req)body+=chunk;
    const {method,params,id}=JSON.parse(body);
    calls.push(method);
    if(method==='initialize'){
      res.setHeader('mcp-session-id','fixture');
      res.end(JSON.stringify({jsonrpc:'2.0',id,result:{protocolVersion:params.protocolVersion,capabilities:{tools:{}}}}));
      return;
    }
    assert.equal(req.headers['mcp-session-id'],'fixture');
    if(method==='notifications/initialized'){res.writeHead(202);res.end();return;}
    if(params.name==='lanhu_resolve_invite_link'){
      assert.deepEqual(params.arguments,{invite_url:invite});
      res.end(JSON.stringify({jsonrpc:'2.0',id,result:{content:[{type:'text',text:JSON.stringify(resolution)}]}}));
      return;
    }
    assert.equal(params.arguments.url,url);
    assert.deepEqual(params.arguments.page_names,['说明']);
    assert.equal(params.name,'lanhu_get_ai_analyze_page_result');
    res.setHeader('Content-Type','text/event-stream');
    const result={content:[{type:'text',text:'原型正文'},{type:'image',mimeType:'image/png',data:Buffer.from('image').toString('base64')}]};
    res.end('event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\ndata: '+JSON.stringify({jsonrpc:'2.0',id,result})+'\n\n');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const {port}=server.address() as import('node:net').AddressInfo;
  // Redirect only the test process's loopback socket. Production has no endpoint override.
  const shim=join(root,'loopback.mjs');
  writeFileSync(shim,`import http from 'node:http';import {syncBuiltinESMExports} from 'node:module';
    import assert from 'node:assert/strict';
    const send=http.request;
    http.request=(address,opts,cb)=>{
      const url=new URL(address);
      assert.equal(url.origin,'http://127.0.0.1:18013');
      assert.equal(opts.agent,false);
      opts.headers={...opts.headers,Host:url.host};url.port='${port}';
      return send(url,opts,cb);
    };syncBuiltinESMExports();`);
  const caller=join(root,'call.mjs');
  writeFileSync(caller,skillPackage('lanhu-mcp').files['scripts/call.mjs']);
  const args={action:'lanhu_get_ai_analyze_page_result',input:{url,page_names:['说明']}};
  const {stdout}=await promisify(execFile)(process.execPath,['--import',shim,caller,JSON.stringify(args)],{cwd:root,env:{TMPDIR:root},timeout:10000});
  const [text,image]=JSON.parse(stdout);
  assert.equal(text,'原型正文');
  assert.equal(readFileSync(image.path,'utf8'),'image');
  assert.equal(statSync(image.path).mode&0o777,0o600);
  const session=['initialize','notifications/initialized','tools/call','delete'];
  assert.deepEqual(calls.splice(0),session);
  const invoke=async (link:string,resolveOnly=false)=>{
    const request=resolveOnly?{action:'resolve',input:{url:link}}:{...args,input:{...args.input,url:link}};
    const reply=await promisify(execFile)(process.execPath,['--import',shim,caller,JSON.stringify(request)],{cwd:root,env:{TMPDIR:root},timeout:10000});
    return JSON.parse(reply.stdout);
  };
  assert.equal((await invoke(' '+invite+'&#x20; '))[0],'原型正文');
  assert.deepEqual(calls.splice(0),[...session,...session]);
  assert.equal((await invoke(wrap(url),true)).resolved_url,url);
  const sso=(next:string)=>'https://lanhuapp.com/sso/#/main/home?tid=t&redirect_to='+encodeURIComponent(encodeURIComponent(next));
  assert.equal((await invoke(sso(wrap(url)),true)).resolved_url,url);
  await assert.rejects(invoke(sso('https://lanhuapp.com/web/?type=autologout&pathName=%2F')),/lanhu_login_required/);
  assert.equal((await invoke(url.replaceAll('&','&amp;'),true)).resolved_url,url);
  assert.deepEqual(calls,[]);
  resolution={status:'success',resolved_url:url};
  assert.equal((await invoke(invite+'&nbsp;',true)).resolved_url,url);
  assert.deepEqual(calls.splice(0),session);
  for(const bad of ['https://other.invalid/web/#/item/project/product?pid=x','https://lanhuapp.com/web/#/login',invite]){
    resolution={status:'partial_success',resolved_url:wrap(bad)};
    await assert.rejects(invoke(invite));
    assert.deepEqual(calls.splice(0),session,'invalid target must not reach a business tool');
  }
  await assert.rejects(invoke(invite+'&sid=duplicate'));
  await assert.rejects(invoke(wrap('https://example.org/')));
  assert.deepEqual(calls,[]);
});
