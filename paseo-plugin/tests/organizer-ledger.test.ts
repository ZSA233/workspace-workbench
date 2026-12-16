import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { OrganizerDatabase } from '../server/organizer/ledger.ts';
import { OrganizerStore, organizerFailure, organizerHash, type OrganizerLedger } from '../server/organizer/storage.ts';
import type { ProjectRoute } from '../server/projects.ts';
import type { OrganizerRun, WorkspaceAnalysis } from '../shared/organizer.ts';
import { canRetryOrganizer, organizerErrorLabel } from '../client/organizer-errors.ts';

function fixture(t:import('node:test').TestContext) {
  const dir=mkdtempSync(join(tmpdir(),'wb-title-ledger-'));
  const store=new OrganizerDatabase(dir);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  return {dir,store,legacy:join(dir,'ledger.json'),path:join(dir,'ledger.sqlite')};
}
function row(key:string,body:string):WorkspaceAnalysis{
  const material={workspaceId:key,instance:key,fingerprint:'same-commit',name:key,repositories:[],
    evidence:[{id:key,kind:'diff',text:body}],state:'pending',complete:true};
  return {key,title:key,brief:'',items:[],material,committedMaterial:structuredClone(material),futureField:{keep:true}} as unknown as WorkspaceAnalysis;
}
function v1():OrganizerLedger{
  return {version:1,revision:37,workspaces:{},targets:{},conversations:{},jobs:[],runs:[],unlinked:[],future:{deep:['unknown']}};
}

test('oversized v1 migration, material dedup, scoped progress, garbage collection and restart',t=>{
  const {store,legacy,path}=fixture(t);
  const original=v1();
  const body='提交与差异'.repeat(2600);
  for(let i=0;i<160;i++)original.workspaces['w'+i]=row('w'+i,body);
  original.targets.t={id:'t',workspaceKeys:['w1'],session:{enabled:true,controlRevision:4},pendingWrite:{id:'pending',from:'A',to:'B'},
    uncertainWrites:[{id:'old',from:'X',to:'Y'}],history:[{at:'then',from:'X',to:'A'}],workspaceLinks:{w1:{source:'manual',included:true}},more:'keep'} as any;
  original.conversations.a={agentId:'a',cursor:{epoch:'epoch',seq:12},pendingMessage:{seq:13,offset:90},evidence:[],future:true} as any;
  const bytes=JSON.stringify(original);
  assert.ok(Buffer.byteLength(bytes)>8*1024*1024);
  writeFileSync(legacy,bytes);
  assert.deepEqual(store.targets(),original.targets);
  assert.equal(existsSync(path),false);
  const snapshot=store.read();
  assert.deepEqual(store.read(),original);
  assert.equal(statSync(path).mode&0o777,0o600);
  const inspection=new DatabaseSync(path);
  t.after(()=>inspection.close());
  const count=()=>inspection.prepare('SELECT count(*) AS n FROM materials').get()!.n;
  assert.equal(count(),160);
  inspection.exec(`CREATE TRIGGER unchanged BEFORE UPDATE ON records BEGIN SELECT RAISE(ABORT,'unexpected rewrite'); END;`);
  for(let n=0;n<60;n++)store.update(ledger=>ledger.jobs.push({id:String(n),state:'complete'} as any));
  inspection.exec('DROP TRIGGER unchanged');
  assert.equal(store.read().jobs.length,40);
  store.update(ledger=>{ledger.workspaces.w1.material.evidence[0].text='working change';});
  assert.equal(count(),161);
  assert.equal(store.read().workspaces.w1.committedMaterial!.evidence[0].text,body);
  for(let n=0;n<12;n++)store.update(ledger=>{ledger.workspaces.w1.material.evidence[0].text='edit '+n;});
  assert.equal(count(),161);
  store.update(l=>{l.workspaces.new=row('new',body);delete l.workspaces.w1;});
  assert.equal(count(),160);
  store.close();
  assert.equal(snapshot.workspaces.w1.material.evidence[0].text,body,'older snapshots survive replacement and collection');
  assert.equal(store.read().workspaces.new.material.evidence[0].text,body);
  assert.deepEqual(store.read().targets,original.targets);
  assert.deepEqual(store.read().conversations,original.conversations);
  assert.deepEqual(store.read().future,original.future);
  assert.equal(readFileSync(legacy,'utf8'),bytes);
  assert.equal(inspection.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok');
});

test('cross-connection edits, rollback during persistence and interrupted writer never lose a committed title receipt',t=>{
  const {dir,store,path}=fixture(t);
  const second=new OrganizerDatabase(dir);
  t.after(()=>second.close());
  store.update(l=>{l.workspaces.first=row('first','commit');});
  second.update(l=>{l.receipt={value:1};});
  store.update(l=>{l.receipt2={value:2};});
  const before=second.read();
  assert.deepEqual(before.receipt,{value:1});
  assert.deepEqual(before.receipt2,{value:2});
  const db=new DatabaseSync(path);
  db.exec("CREATE TRIGGER interrupt BEFORE INSERT ON ledger BEGIN SELECT RAISE(ABORT,'simulated failure'); END;");
  assert.throws(()=>store.update(l=>{l.workspaces.first.material.name='lost';delete l.receipt;}),/simulated failure/);
  db.exec('DROP TRIGGER interrupt');
  db.close();
  assert.deepEqual(store.read(),before);
  execFileSync(process.execPath,['--input-type=module','-e',`
    import {DatabaseSync} from 'node:sqlite';
    const db=new DatabaseSync(process.argv[1]);
    db.exec("BEGIN IMMEDIATE; DELETE FROM records; DELETE FROM materials; DELETE FROM ledger");
    process.exit(0);
  `,path]);
  store.close();
  assert.deepEqual(store.read(),before);
  assert.throws(()=>store.update(l=>{l.workspaces.first.title='aborted';throw Error('abort');}),/abort/);
  assert.deepEqual(second.read(),before);
});

test('failed migration never accepts an empty replacement or follows symbolic links',t=>{
  const {dir,store,legacy,path}=fixture(t);
  writeFileSync(legacy,'{');
  assert.throws(()=>store.read(),/organizer_ledger_invalid/);
  assert.equal(readFileSync(legacy,'utf8'),'{');
  writeFileSync(legacy,JSON.stringify({...v1(),version:2}));
  assert.throws(()=>store.read(),/organizer_ledger_invalid/);
  writeFileSync(legacy,JSON.stringify(v1()));
  assert.deepEqual(store.read(),v1());
  store.close();
  const other=join(dir,'other');mkdirSync(other);
  symlinkSync(path,join(other,'ledger.sqlite'));
  const linked=new OrganizerDatabase(other);
  t.after(()=>linked.close());
  assert.throws(()=>linked.read(),/organizer_ledger_invalid/);
});

test('new runs are transactionally retained with the latest 30, older indexed traces remain readable',t=>{
  const {dir}=fixture(t);
  const root=join(dir,'organizer','hosts',organizerHash('host').slice(0,24));
  const store=new OrganizerStore({stateRoot:dir} as ProjectRoute,'host');
  t.after(()=>store.close());
  const run={id:'historical',state:'complete',input:'old'} as OrganizerRun;
  mkdirSync(join(root,'runs'),{recursive:true});
  writeFileSync(join(root,'runs',organizerHash(run.id)+'.json'),JSON.stringify(run));
  writeFileSync(join(root,'ledger.json'),JSON.stringify({...v1(),runs:[run]}));
  assert.deepEqual(store.run(run.id),run);
  const input='x'.repeat(8*1024*1024+5);
  store.addRun({...run,id:'large',input});
  store.close();
  assert.equal(store.run('large')!.input.length,input.length);
  for(let n=0;n<31;n++)store.addRun({...run,id:'r'+n});
  assert.throws(()=>store.run(run.id),/organizer_run_missing/);
  assert.throws(()=>store.run('large'),/organizer_run_missing/);
  assert.equal(store.run('r30')!.input,'old');
  const db=new DatabaseSync(join(root,'ledger.sqlite'));
  assert.equal(db.prepare('SELECT count(*) n FROM run_data').get()?.n,30);
  db.close();
});

test('persistent storage faults keep actionable messages across RPC translation and suppress blind retries',()=>{
  for(const errcode of [8,11,13,26,10]){
    const code=organizerFailure({code:'ERR_SQLITE_ERROR',errcode});
    assert.equal(canRetryOrganizer(code),false);
    assert.equal(canRetryOrganizer(organizerErrorLabel(code)),false);
    assert.match(organizerErrorLabel(code),/[\u3400-\u9fff]/);
  }
  assert.match(organizerErrorLabel('organizer_storage_limit'),/旧版/);
  assert.equal(canRetryOrganizer('organizer_storage_busy'),true);
  assert.equal(canRetryOrganizer('organizer_model_http_502'),true);
});
