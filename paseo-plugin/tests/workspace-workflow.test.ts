import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, readFileSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Service } from '../server/backend/service.ts';
import { loadConfig } from '../server/backend/config.ts';
import { hash, stable } from '../server/backend/storage.ts';
import { workspaceInstanceKey } from '../shared/workspace-lineage.ts';
import { requirementScope, sessionRequirementDirty, sessionRequirementState } from '../shared/requirement-scope.ts';
import type { WorkspaceAnalysis, WorkspaceMaterial } from '../shared/organizer.ts';

const git = (path:string,...args:string[]) => execFileSync('git',['-C',path,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const commit = (path:string,name:string) => { writeFileSync(join(path,name),name+'\n');git(path,'add',name);git(path,'commit','-qm',name);return git(path,'rev-parse','HEAD'); };
async function fixture(run:(service:Service,repo:string,root:string)=>Promise<void>) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'wb-workflow-'))),repo=join(root,'app');mkdirSync(repo);
  git(repo,'init','-qb','main');git(repo,'config','user.name','Fixture');git(repo,'config','user.email','fixture@example.invalid');
  const main=commit(repo,'initial.txt');git(repo,'update-ref','refs/remotes/origin/main',main);
  git(repo,'switch','-qc','test-seed');const test=commit(repo,'unrelated-test.txt');git(repo,'update-ref','refs/remotes/origin/test',test);git(repo,'switch','-q','main');
  const config=join(root,'project.json');writeFileSync(config,JSON.stringify({schemaVersion:1,project:{id:'fixture'},sourceRoot:root,stateRoot:join(root,'state'),workspaceRoot:join(root,'workspaces'),socketPath:join(root,'s.sock'),repositories:[{id:'app',path:'app'}],discovery:{mode:'manual'},management:{enabled:true}}));
  const service=new Service(loadConfig(config));try { await run(service,repo,root); } finally { await service.close();rmSync(root,{recursive:true,force:true}); }
}
const analysis = (material:WorkspaceMaterial):WorkspaceAnalysis => ({key:material.instance,title:material.name,brief:'',items:[],material});
const materials = (s:Service,w:any) => s.handle('organizer.materials',{workspaceId:w.id,instance:workspaceInstanceKey(w),committedOnly:true}) as Promise<WorkspaceMaterial>;

test('old calls retain HEAD, explicit bases win, purposes add optional defaults without touching the source checkout',()=>fixture(async(s,repo)=>{
  git(repo,'switch','-q','test-seed');writeFileSync(join(repo,'initial.txt'),'uncommitted source\n');
  const old=await s.handle('workspace.create',{name:'legacy'});assert.equal(old.repositories[0].baseSha,git(repo,'rev-parse','HEAD'));assert.equal(old.usage,undefined);
  const unclassified=await s.handle('workspace.create',{name:'unclassified-parent',purpose:'test-integration',parentWorkspaceId:old.id});assert.deepEqual(unclassified.usage.requirements,[],'provenance alone does not classify a legacy parent as a requirement');
  const dev=await s.handle('workspace.create',{name:'feature',purpose:'development'});assert.equal(dev.repositories[0].baseSha,git(repo,'rev-parse','origin/main'));
  commit(dev.repositories[0].worktreePath,'requirement.txt');
  const continuation=await s.handle('workspace.create',{name:'continuation',purpose:'development',parentWorkspaceId:dev.id});assert.equal(continuation.repositories[0].baseSha,git(dev.repositories[0].worktreePath,'rev-parse','HEAD'));
  const test=await s.handle('workspace.create',{name:'carrier',purpose:'test-integration',parentWorkspaceId:dev.id});assert.equal(test.repositories[0].baseSha,git(repo,'rev-parse','origin/test'));assert.equal(test.usage.requirements[0].instanceKey,workspaceInstanceKey(dev as any));assert.equal(test.advisories[0].code,'test_integration_carrier');
  const explicit=await s.handle('workspace.create',{name:'explicit',purpose:'test-integration',parentWorkspaceId:dev.id,baseRefs:{app:'origin/main'}});assert.equal(explicit.repositories[0].baseSha,git(repo,'rev-parse','origin/main'));
  assert.equal(readFileSync(join(repo,'initial.txt'),'utf8'),'uncommitted source\n');assert.equal(git(repo,'branch','--show-current'),'test-seed');
  const settings=s.workspaces.workflow.settings();await s.handle('workflow.settings.save',{...settings,enabled:false});
  const disabled=await s.handle('workspace.create',{name:'disabled',purpose:'test-integration',parentWorkspaceId:dev.id});assert.equal(disabled.repositories[0].baseSha,git(dev.repositories[0].worktreePath,'rev-parse','HEAD'));assert.deepEqual(disabled.advisories,[]);assert.equal(disabled.usage.purpose,'test-integration');
  writeFileSync(join(s.config.stateRoot,'workflow-settings.json'),'{invalid');
  assert.equal((await s.handle('workspace.create',{name:'legacy-with-broken-guidance'})).state,'active');
  const optional=await s.handle('workspace.create',{name:'purpose-with-broken-guidance',purpose:'development'});assert.equal(optional.state,'active');assert.equal(optional.advisories[0].code,'workflow_guidance_unavailable');
}));

test('a TEST carrier can include other requirements while production follows only its exact source once',()=>fixture(async(s,repo)=>{
  const dev=await s.handle('workspace.create',{name:'feature',purpose:'development'}),devPath=dev.repositories[0].worktreePath;
  const head=commit(devPath,'requirement.txt');
  const carrier=await s.handle('workspace.create',{name:'test-carrier',purpose:'test-integration',requirementWorkspaceIds:[dev.id]});
  git(carrier.repositories[0].worktreePath,'merge','--no-ff','-qm','test requirement',dev.repositories[0].branch);
  const before=await materials(s,dev);assert.equal(before.state,'pending');
  git(repo,'update-ref','refs/remotes/origin/main',head);
  const a=analysis(await materials(s,dev)),t=analysis(await materials(s,carrier)),duplicate=structuredClone(t);duplicate.key=duplicate.material.instance='second:instance';
  const rows={[a.key]:a,[t.key]:t,[duplicate.key]:duplicate},target={workspaceKeys:[t.key,duplicate.key]};
  assert.deepEqual(t.material.contribution,{unattributed:[],issues:[]});assert.equal(sessionRequirementState(rows,target),'deployed');assert.equal(requirementScope(rows,target.workspaceKeys).modelRows.length,1);assert.equal(sessionRequirementDirty(rows,target),false);
  assert.notEqual(git(repo,'rev-parse','origin/test'),git(repo,'rev-parse','origin/main'));
  const legacy=structuredClone(t);delete legacy.material.usage;legacy.material.state='pending';assert.equal(sessionRequirementState({[legacy.key]:legacy},{workspaceKeys:[legacy.key]}),'pending');
}));

test('carrier-only fixes stay visible until returned, including equivalent cherry-picked recovery',()=>fixture(async(s,repo)=>{
  const dev=await s.handle('workspace.create',{name:'feature',purpose:'development'}),devPath=dev.repositories[0].worktreePath;
  const head=commit(devPath,'requirement.txt');git(repo,'update-ref','refs/remotes/origin/main',head);
  const carrier=await s.handle('workspace.create',{name:'test-carrier',purpose:'test-integration',requirementWorkspaceIds:[dev.id]}),path=carrier.repositories[0].worktreePath;
  git(path,'merge','--no-ff','-qm','test requirement',dev.repositories[0].branch);const fix=commit(path,'test-found-fix.txt');
  let a=analysis(await materials(s,dev)),t=analysis(await materials(s,carrier));assert.equal(t.material.contribution?.unattributed[0].sha,fix);assert.equal(sessionRequirementState({[a.key]:a,[t.key]:t},{workspaceKeys:[t.key]}),'pending');
  git(devPath,'cherry-pick',fix);a=analysis(await materials(s,dev));t=analysis(await materials(s,carrier));assert.deepEqual(t.material.contribution?.unattributed,[]);assert.equal(sessionRequirementState({[a.key]:a,[t.key]:t},{workspaceKeys:[t.key]}),'pending');
  git(repo,'update-ref','refs/remotes/origin/main',git(devPath,'rev-parse','HEAD'));a=analysis(await materials(s,dev));assert.equal(sessionRequirementState({[a.key]:a,[t.key]:t},{workspaceKeys:[t.key]}),'deployed');
  const oldStamp=t.material.scopeKey;commit(devPath,'another-requirement-fix.txt');const facts=await s.handle('organizer.versions',{workspaceIds:[carrier.id],factsOnly:true});assert.notEqual(facts.facts[carrier.id].scopeKey,oldStamp,'source commits invalidate only dependent carrier attribution');
  git(repo,'pack-refs','--all','--prune');const packed=await s.workspaces.workflow.scopeKey(carrier);commit(devPath,'packed-source-fix.txt');git(repo,'pack-refs','--all','--prune');assert.notEqual(await s.workspaces.workflow.scopeKey(carrier),packed,'packed source refs must invalidate attribution after a new commit');
}));

test('a continued development source retains its original requirement instead of declaring an isolated follow-up deployed',()=>fixture(async(s,repo)=>{
  const original=await s.handle('workspace.create',{name:'original',purpose:'development'});commit(original.repositories[0].worktreePath,'original-requirement.txt');
  const follow=await s.handle('workspace.create',{name:'follow-up',purpose:'development',parentWorkspaceId:original.id});
  assert.equal(follow.usage.requirements[0].instanceKey,workspaceInstanceKey(original as any));
  const fix=commit(follow.repositories[0].worktreePath,'independent-follow-up.txt');git(repo,'cherry-pick',fix);git(repo,'update-ref','refs/remotes/origin/main',git(repo,'rev-parse','HEAD'));
  const carrier=await s.handle('workspace.create',{name:'carrier',purpose:'test-integration',requirementWorkspaceIds:[follow.id]});
  git(carrier.repositories[0].worktreePath,'merge','--no-ff','-qm','test follow-up',follow.repositories[0].branch);
  const a=analysis(await materials(s,original)),b=analysis(await materials(s,follow)),t=analysis(await materials(s,carrier)),rows={[a.key]:a,[b.key]:b,[t.key]:t};
  assert.equal(a.material.state,'pending');assert.equal(b.material.state,'deployed');assert.equal(requirementScope(rows,[t.key]).modelRows.length,2);assert.equal(sessionRequirementState(rows,{workspaceKeys:[t.key]}),'pending');
}));

test('creation recovery keeps frozen usage and Git plans after defaults or source instances change',()=>fixture(async(s,repo)=>{
  const dev=await s.handle('workspace.create',{name:'feature',purpose:'development'}),original=s.workspaces.creation.materialize.bind(s.workspaces.creation);let fail=true;
  s.workspaces.creation.materialize=async(plan,w)=>{if(fail)throw Error('injected');return original(plan,w);};
  const request={name:'carrier',requestId:'durable-create',purpose:'test-integration',requirementWorkspaceIds:[dev.id]};await assert.rejects(s.handle('workspace.create',request));
  const saved=s.workspaces.get('carrier'),base=saved.repositories[0].baseSha,source=saved.usage.requirements[0].instanceKey;
  renameSync(s.workspaces.records.recordPath(dev.id),s.workspaces.records.recordPath(dev.id)+'.gone');
  const settings=s.workspaces.workflow.settings();s.workspaces.workflow.saveSettings({...settings,enabled:false});git(repo,'update-ref','refs/remotes/origin/test','origin/main');fail=false;
  const recovered=await s.handle('workspace.create',request);assert.equal(recovered.state,'active');assert.equal(recovered.repositories[0].baseSha,base);assert.equal(recovered.usage.requirements[0].instanceKey,source);
  assert.equal((await s.handle('workspace.create',request)).reused,true);const status=await s.handle('workspace.operation.status',{operationId:request.requestId});assert.equal(status.usage.requirements[0].instanceKey,source);
  s.workspaces.workflow.advisories=()=>{throw Error('optional advice failed');};const successful=await s.handle('workspace.create',request);assert.equal(successful.state,'active');assert.equal(successful.advisories[0].code,'workflow_guidance_unavailable');
}));

test('usage edits preserve unknown fields/history and reject replaced instances or stale dialogs',()=>fixture(async(s)=>{
  const dev=await s.handle('workspace.create',{name:'feature'}),carrier=await s.handle('workspace.create',{name:'carrier'});carrier.future={keep:true};s.workspaces.records.save(carrier,false);
  const params={workspaceId:carrier.id,instanceKey:workspaceInstanceKey(carrier as any),revision:hash(stable(null)),purpose:'test-integration',requirementWorkspaceIds:[dev.id],requirementInstanceKeys:{[dev.id]:workspaceInstanceKey(dev as any)}};
  const saved=await s.handle('workspace.usage.save',params);assert.deepEqual(saved.future,{keep:true});assert.equal(saved.usageHistory.length,1);assert.equal(saved.usage.requirements[0].instanceKey,workspaceInstanceKey(dev as any));
  const fresh=await s.handle('workspace.usage.get',{workspaceId:carrier.id,instanceKey:workspaceInstanceKey(carrier as any)});assert.equal(fresh.usageRevision,saved.usageRevision);assert.equal(fresh.usage.purpose,'test-integration');
  await assert.rejects(s.handle('workspace.usage.get',{workspaceId:carrier.id,instanceKey:'reused-id'}),/替换/);
  await assert.rejects(s.handle('workspace.usage.save',params),/已更新/);
  await assert.rejects(s.handle('workspace.usage.save',{...params,instanceKey:'wrong'}),/已变化/);
  await assert.rejects(s.handle('workspace.usage.save',{...params,revision:saved.usageRevision,requirementInstanceKeys:{[dev.id]:'reused-id'}}),/替换/);
  const missing=analysis(await materials(s,saved));assert.equal(sessionRequirementState({[missing.key]:missing},{workspaceKeys:[missing.key]}),'unknown');
  const row=analysis(await materials(s,dev));row.material.sourceAvailable=false;assert.equal(sessionRequirementState({[row.key]:row,[missing.key]:missing},{workspaceKeys:[missing.key]}),'unknown');
}));

test('development detail gives non-blocking Git evidence; valid development-to-TEST integration does not warn',()=>fixture(async(s,repo)=>{
  const dev=await s.handle('workspace.create',{name:'feature',purpose:'development'}),path=dev.repositories[0].worktreePath;commit(path,'requirement.txt');
  git(path,'merge','--no-ff','-qm','merge TEST for example','origin/test');
  const warnings=await s.workspaces.workflow.inspect(s.workspaces.get(dev.id));assert.equal(warnings[0].code,'test_changes_in_development');assert.ok(warnings[0].commits!.length>=2);assert.equal(git(path,'status','--porcelain'),'');
  assert.deepEqual(await s.workspaces.workflow.inspect(s.workspaces.get(dev.id)),warnings);
  const carrier=await s.handle('workspace.create',{name:'carrier',purpose:'test-integration',requirementWorkspaceIds:[dev.id]});git(carrier.repositories[0].worktreePath,'merge','--no-ff','-qm','receive requirement',dev.repositories[0].branch);assert.deepEqual(await s.workspaces.workflow.inspect(carrier),[]);
  const settings=s.workspaces.workflow.settings();s.workspaces.workflow.saveSettings({...settings,enabled:false});assert.deepEqual(await s.workspaces.workflow.inspect(s.workspaces.get(dev.id)),[]);
}));

test('commits already identified as this requirement are not warned as extra TEST work',()=>fixture(async(s,repo)=>{
  const source=await s.handle('workspace.create',{name:'source',purpose:'development'});const own=commit(source.repositories[0].worktreePath,'own-requirement.txt');git(repo,'update-ref','refs/remotes/origin/test',own);
  const derived=await s.handle('workspace.create',{name:'derived',purpose:'development',requirementWorkspaceIds:[source.id],baseRefs:{app:'origin/test'}});
  assert.deepEqual(await s.workspaces.workflow.inspect(derived),[]);
}));
