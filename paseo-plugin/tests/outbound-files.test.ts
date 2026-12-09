import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp,mkdir,writeFile,rm,symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Workspaces } from '../server/backend/workspaces.ts';
import { loadConfig } from '../server/backend/config.ts';
import { FileRoots,fileVersion } from '../server/backend/file-roots.ts';
import { readOutboundFile } from '../server/backend/outbound-file.ts';
import { stat } from 'node:fs/promises';
import { pollOutbound,outboundState,outboundExecutionLabel } from '../client/outbound-display.ts';

test('outbound server reads pin workspace instance and file version and support explicit read-only files and reject escapes and symlinks',async()=>{
 const root=await mkdtemp(join(tmpdir(),'wb-outbound-files-'));
 let workspaces:Workspaces|undefined;
 try{
  const repo=join(root,'repo');await mkdir(repo);execFileSync('git',['init','-q',repo]);
  const file=join(repo,'report.pdf');await writeFile(file,Buffer.alloc(512*1024+11,7));
  const configPath=join(root,'project.json');await writeFile(configPath,JSON.stringify({schemaVersion:1,sourceRoot:root,repositories:[{id:'repo',path:'repo'}],management:{enabled:true}}));
  workspaces=new Workspaces(loadConfig(configPath));const roots=new FileRoots(workspaces),context=await roots.context('main');
  const request={workspaceId:'main',instance:context.instance,path:'repo/report.pdf',version:fileVersion(await stat(file)),offset:0};
  const chunk=await readOutboundFile(roots,request);assert.equal(Buffer.from(chunk.data,'base64').length,512*1024);
  assert.equal(createHash('sha256').update(Buffer.from(chunk.data,'base64')).digest('hex'),chunk.sha256);
  await writeFile(file,'changed');
  await assert.rejects(readOutboundFile(roots,{...request,offset:512*1024}),/changed/);
  await assert.rejects(readOutboundFile(roots,{...request,path:'../outside'}));
  const metadata=join(repo,'.git/config'),metadataVersion=fileVersion(await stat(metadata));
  const exported=await readOutboundFile(roots,{...request,path:'repo/.git/config',version:metadataVersion});
  assert.ok(Buffer.from(exported.data,'base64').toString().includes('[core]'));
  await mkdir(join(repo,'.workspace'),{recursive:true});const note=join(repo,'.workspace/report.md');await writeFile(note,'explicit read-only note');
  const noteRead=await readOutboundFile(roots,{...request,path:'repo/.workspace/report.md',version:fileVersion(await stat(note))});
  assert.equal(Buffer.from(noteRead.data,'base64').toString(),'explicit read-only note');
  await symlink(tmpdir(),join(root,'escape'));
  await assert.rejects(readOutboundFile(roots,{...request,path:'escape/file.pdf'}));
  await assert.rejects(readOutboundFile(roots,{...request,instance:'another'}));
 }finally{await workspaces?.observationRecords.close();await rm(root,{recursive:true,force:true});}
});
test('receipt presentation never labels accepted as read or unknown as complete',()=>{
 assert.equal(outboundState('accepted'), '平台已接收');
 assert.equal(outboundState('uncertain'), '结果待核对');
 assert.equal(pollOutbound({files:[{state:'uncertain'}]} as any),false);
 assert.equal(pollOutbound({files:[{state:'pending'}]} as any),2000);
 assert.equal(outboundExecutionLabel({execution:{state:'waiting',waitReason:'configuration'}} as any,'submitted'),'等待钉钉账号就绪');
 assert.equal(outboundExecutionLabel({execution:{state:'waiting',waitReason:'receipt'}} as any,'submitted'),'等待平台回执');
});
