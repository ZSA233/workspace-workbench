import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { localPackages } from '../server/workspace-skills/local.ts';
import { SkillInstallations } from '../server/workspace-skills/installations.ts';
import { skillPackage, hostSkillCaller } from '../server/workspace-skills/packages.ts';
import { discoverCodexSkill } from '../server/workspace-skills/discovery.ts';

test('standalone packages are portable and have independent Workspace ownership',async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'wb-local-skills-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const store=new SkillInstallations(join(root,'state'));
  const targets=['one','two'].map(id=>{
    const cwd=join(root,id);
    mkdirSync(cwd);
    execFileSync('git',['init','-q',cwd]);
    return {workspaceId:id,workspaceName:id,instanceKey:id,cwd};
  });
  const [a,b]=targets;
  const id='lanhu-mcp';
  const install={projectConfig:'fixture',packageId:id,action:'install' as const};
  const run=(request:Parameters<typeof localPackages>[0])=>localPackages(request,store,targets).find(pkg=>pkg.id===id)!.targets;
  assert.throws(()=>run({...install,...a,packageId:'dingtalk-resources'}),/unavailable/);
  assert.throws(()=>run({...install,...a,instanceKey:'other'}),/unavailable/);
  assert.deepEqual(skillPackage('dingtalk-resources').files['scripts/call.mjs'],hostSkillCaller());
  const first=run({...install,...a});
  assert.deepEqual(first.map(row=>row.installed),[true,false]);
  assert.throws(()=>run({...install,...a}),/revision_conflict/);
  const path=(cwd:string)=>join(store.location(cwd,id),'scripts/call.mjs');
  assert.equal(existsSync(path(b.cwd)),false);
  const discovery=await discoverCodexSkill(a.cwd,id);
  if(discovery.detail!=='codex_cli_unavailable')assert.equal(discovery.state,'discovered',JSON.stringify(discovery));
  const both=run({...install,...b});
  assert.deepEqual(both.map(row=>row.installed),[true,true]);
  assert.deepEqual(readFileSync(path(a.cwd)),readFileSync(path(b.cwd)));
  for(const [action,url,error] of [['lanhu_say','https://lanhuapp.com','lanhu_read_only'],['lanhu_get_pages','https://example.org','lanhu_invalid_url']]){
    const check=spawnSync(process.execPath,[path(b.cwd)],{env:{},cwd:b.cwd,input:JSON.stringify({action,input:{url}}),encoding:'utf8'});
    assert.equal(check.status,1);
    assert.equal(JSON.parse(check.stderr).error,error);
  }
  writeFileSync(path(b.cwd),'user edit');
  run({...install,...both[0],action:'remove'});
  assert.equal(existsSync(path(a.cwd)),false);
  assert.equal(run({...install,...both[1],action:'remove'})[1].modified,true);
  assert.equal(readFileSync(path(b.cwd),'utf8'),'user edit');
});

test('standalone caller preserves the selected version, handles SSE and saves private image files',async t=>{
  const {createServer}=await import('node:http');
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const {statSync}=await import('node:fs');
  const root=realpathSync(mkdtempSync(join(tmpdir(),'wb-lanhu-call-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const url='https://lanhuapp.com/web/#/item/project/product?pid=p&docId=d&versionId=v1';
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
  assert.deepEqual(calls,['initialize','notifications/initialized','tools/call','delete']);
});
