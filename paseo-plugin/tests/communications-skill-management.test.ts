import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test, { type TestContext } from 'node:test';
import { parseCatalog } from '../shared/communications-skills.ts';
import { withProject } from '../server/projects.ts';
import { ArchiveServiceError, type CommunicationsConnection } from '../server/communications-connection.ts';
import { RemoteInstallation } from '../server/workspace-skills/communications-installation.ts';
import { SkillWrites, manageWrite, lookupWrite } from '../server/workspace-skills/communications-writes.ts';

function project(t:TestContext) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'wb-skill-recovery-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'.workspace-workbench'));
  const projectConfig=join(root,'.workspace-workbench','project.json');
  writeFileSync(projectConfig,JSON.stringify({sourceRoot:'..',stateRoot:'state',workspaceRoot:'..'}));
  return {projectConfig};
}
const consumerId='wb',skillId='ledger',requestId='original',grant={installationId:'installed',revision:3};
const record={requestId,id:skillId,toolId:'save',version:'1',fingerprint:'hash',nativeSessionId:'first',
  binding:'original-binding',installationRevision:3,updatedAt:0,completed:false,state:'dispatching'};
const draft={itemId:'doc1',itemVersion:1,sha256:'a'.repeat(64),title:'first',content:'first',operation:'create',
  bindingId:'folder',state:'received',runId:'run',awaitingReview:true};
const waiting={requestId,runId:'run',state:'waiting',submissionState:'not_submitted',awaitingReview:true};
function source(archive:(path:string,method?:string,body?:any)=>Promise<unknown>){
  return {current:()=>{},connection:{archive} as unknown as CommunicationsConnection,consumerId,skillId,grant};
}

test('catalog skips unaddressable versions without hiding unrelated skills',()=>{
  const item={id:'one',version:'1',revision:1,name:'first',toolIds:[],enabled:true,available:true};
  const inventory=parseCatalog({protocolVersion:1,items:[item,{...item,id:'two',version:'.'}]});
  assert.equal(inventory.skipped,1);
  assert.equal(inventory.catalog.items[0].id,'one');
});

test('install preview strips private fields and same-version renewal requires current revision and digest',async()=>{
  let posts=0;
  const frozen={skillId,consumerId,version:'1',...grant,enabled:true,available:false,
    unavailableReason:'skill_bridge_scope_changed',authorityDigest:'old',tools:[],resources:[]};
  const api=source(async(path,method,body)=>{
    if(path.includes('installation-preview?'))return {...frozen,available:true,authorityDigest:'new',
      tools:[{id:'save',effect:'write',secret:'omitted'}],resources:[{toolId:'save',sourceAccountId:'visible',credential:'omitted'}]};
    if(method!=='POST')return frozen;
    posts++;
    assert.equal(body.authorityDigest,'new');
    assert.equal(body.revision,3);
    assert.equal(body.enabled,true);
    assert.ok(body.requestId);
    return {...frozen,revision:4,authorityDigest:'new',available:true};
  });
  const remote=new RemoteInstallation(api,consumerId,skillId);
  const preview=await remote.preview('1');
  assert.ok(!JSON.stringify(preview).includes('omitted'));
  assert.equal(preview.resources?.[0].sourceAccountId,'visible');
  assert.equal((await remote.health('1',grant)).state,'changed');
  await assert.rejects(remote.configure('1',{installationRevision:2,authorityDigest:'new'}),/revision_changed/);
  assert.equal(posts,0);
  const fresh=await remote.configure('1',{installationRevision:preview.revision,authorityDigest:preview.authorityDigest});
  assert.equal(fresh?.revision,4);
  assert.equal(posts,1);
});

test('pending journal persists original binding across sessions, isolates installs and only releases proven rejection',async t=>{
  const config=project(t);
  withProject(config,()=>new SkillWrites(consumerId,grant.installationId).save(record));
  await withProject(config,async()=>{
    const db=new SkillWrites(consumerId,grant.installationId);
    const before=db.pending(record.fingerprint)!;
    assert.equal(before.requestId,requestId);
    assert.equal(new SkillWrites(consumerId,'another').find(requestId),null);
    assert.ok(!JSON.stringify(db.recent()).includes(record.binding));
    const remote=source(async(path,method)=>{
      assert.notEqual(method,'POST');
      const route=new URL(path,'https://fixture.test/');
      assert.equal(route.searchParams.get('binding'),record.binding);
      assert.equal(route.searchParams.get('nativeSessionId'),record.nativeSessionId);
      throw new ArchiveServiceError(404,'agent_skill_invocation_missing');
    });
    const lost=db.record(before,await lookupWrite(remote,before));
    assert.equal(lost.state,'uncertain');
    assert.ok(db.pending(record.fingerprint));
    db.record(lost,{requestId,state:'failed',submissionState:'not_submitted',admitted:false,error:'invalid_skill_bridge_arguments'});
    assert.equal(db.pending(record.fingerprint),undefined);
    assert.ok(db.find(requestId)?.completed);
    const recovered = await lookupWrite(remote,db.find(requestId)!);
    assert.equal(recovered.admitted,false);
    assert.equal(recovered.submissionState,'not_submitted');
  });
});

test('draft decision lost after POST cannot be replayed, GET settles only the captured original version',async t=>{
  await withProject(project(t),async()=>{
    const db=new SkillWrites(consumerId,grant.installationId);
    db.save(record);
    let posts=0,delivered=false;
    const api=source(async(path,method,body)=>{
      if(method==='POST'){
        posts++;
        assert.equal(body.nativeSessionId,'first');
        assert.equal(body.binding,record.binding);
        assert.equal(body.itemVersion,1);
        assert.equal(body.sha256,draft.sha256);
        assert.ok(body.actionRequestId);
        assert.equal(body.title,undefined);
        throw Error('timeout');
      }
      if(path.includes('/draft?'))return {...draft,state:delivered?'delivered':'ready'};
      return delivered ? {...waiting,state:'complete',submissionState:'submitted',awaitingReview:false,result:{ok:true}} : waiting;
    });
    const input={decision:'publish' as const,itemId:draft.itemId,itemVersion:1,sha256:draft.sha256};
    await manageWrite(api,requestId);
    await assert.rejects(manageWrite(api,requestId,{...input,itemVersion:2}),/draft_changed/);
    assert.equal((await manageWrite(api,requestId,input)).progress.actionPending,'publish');
    await assert.rejects(manageWrite(api,requestId,input),/draft_changed/);
    delivered=true;
    const final=await manageWrite(api,requestId);
    assert.equal(final.progress.completed,true);
    assert.equal(final.progress.itemState,'delivered');
    assert.equal(posts,1);
    assert.ok(!JSON.stringify(final).includes(record.binding));
  });
});

test('revocation hides draft and blocks publication even with previous preview',async t=>{
  await withProject(project(t),async()=>{
    const db=new SkillWrites(consumerId,grant.installationId);
    db.save(record);
    await manageWrite(source(async path=>path.includes('/draft?')?draft:waiting),requestId);
    const restricted=source(async path=>{
      assert.ok(!path.includes('/draft'));
      return {...waiting,restricted:true,result:{private:'hidden'}};
    });
    const checked=await manageWrite(restricted,requestId);
    assert.equal(checked.progress.restricted,true);
    assert.equal(checked.draft,undefined);
    assert.ok(db.pending(record.fingerprint));
    await assert.rejects(manageWrite(restricted,requestId,{...draft,decision:'discard'}),/draft_changed/);
  });
});
