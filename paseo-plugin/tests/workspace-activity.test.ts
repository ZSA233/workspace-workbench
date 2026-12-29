import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { loadConfig } from '../server/backend/config.ts';
import { Git } from '../server/backend/git.ts';
import { WorkspaceActivityIndex } from '../server/backend/workspace-activity.ts';

const oldDate = '2020-01-01T00:00:00Z';
const now = Date.parse('2026-01-01T00:00:00Z');
const git = (cwd: string, args: string[], date = oldDate) => execFileSync('git', ['-C', cwd, ...args], {
  env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  encoding: 'utf8',
}).trim();
async function until(predicate: () => boolean) {
  const end = Date.now() + 7_000;
  while (!predicate() && Date.now() < end) await delay(15);
  assert.ok(predicate(), 'Workspace activity did not settle');
}
async function fixture(commitAt = oldDate) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'wb-activity-')));
  const configPath = join(root, 'project.json');
  await writeFile(configPath, JSON.stringify({ sourceRoot: root, stateRoot: join(root, 'state') }));
  const source = join(root, 'source');
  await mkdir(source);
  git(source, ['init', '-q']);
  git(source, ['config', 'user.name', 'Activity test']);
  git(source, ['config', 'user.email', 'activity@example.invalid']);
  git(source, ['commit', '--allow-empty', '-qm', 'base'], commitAt);
  const config = loadConfig(configPath);
  let at = now;
  const index = new WorkspaceActivityIndex(config, () => at);
  return { root, source, index, advance(ms: number) { at += ms; } };
}
const row = (id: string, path: string) => ({ id, repositories: [{ worktreePath: path }] });

test('only selected and visible rows are checked, and idle time never scans cold workspaces',async()=>{
 const f=await fixture(),{root,source,index}=f,visible=join(root,'visible'),cold=join(root,'cold');
 try{
  for(const path of [visible,cold])git(source,['worktree','add','-q','--detach',path,'HEAD']);const rows=[row('selected',source),row('visible',visible),row('cold',cold)];index.reconcileWorkspaces(rows);await delay(100);assert.equal(index.health().started,0);
  index.view({viewId:'panel',sequence:1,selectedWorkspaceId:'selected',visibleWorkspaceIds:['visible'],selectorOpen:true});await until(()=>index.health().started===2&&index.health().jobs===0);
  assert.equal(index.summary(rows[2]).latestCommitAt,null);const count=index.health();f.advance(3600000);await delay(200);assert.equal(index.health().started,count.started);
  index.view({viewId:'panel',sequence:0,selectedWorkspaceId:'cold'});await delay(100);assert.equal(index.health().started,count.started);
  git(cold,['commit','--allow-empty','-qm','new cold commit'],'2026-01-01T00:01:00Z');index.view({viewId:'panel',sequence:2,selectedWorkspaceId:'cold'});await until(()=>index.summary(rows[2]).latestCommitAt==='2026-01-01T00:01:00+00:00'||Date.parse(index.summary(rows[2]).latestCommitAt||'')===now+60000);
  assert.equal(index.health().started,count.started+1);assert.ok(index.health().maxHeadRunning<=4);assert.ok(index.health().maxGitRunning<=2);
 }finally{await index.close();await rm(root,{recursive:true,force:true});}
});

test('full checks merge and cancellation keeps finished verification and stops manual targets', async t => {
  const f = await fixture();
  const { root, source, index } = f;
  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  try {
    const rows = [row('main', source)];
    for (let i = 0; i < 22; i++) {
      const path = join(root, 'checkout-' + i);
      if(i===21){execFileSync('git',['clone','-q',source,path]);git(path,['config','user.name','Activity test']);git(path,['config','user.email','activity@example.invalid']);}
      else git(source, ['worktree', 'add', '-q', '--detach', path, 'HEAD']);
      rows.push(row('checkout-' + i, path));
    }
    index.reconcileWorkspaces(rows);
    index.startForIds('initial', undefined, false);
    await until(() => index.status('initial').state === 'complete');
    assert.equal(index.health().started, rows.length);
    assert.ok(index.health().gitCommands < rows.length / 2);
    const slowPath = rows.at(-1)!.repositories[0].worktreePath;
    git(slowPath, ['commit', '--allow-empty', '-qm', 'separate slow commit']);
    const slowHead = git(slowPath, ['rev-parse', 'HEAD']);
    const originalRun = Git.prototype.run;
    t.mock.method(Git.prototype, 'run', async function(this: Git, ...args: Parameters<Git['run']>) {
      // Keep one real read unfinished regardless of how quickly the other
      // batches drain; cancellation must not race a fully completed scan.
      if (this.path === slowPath || args[0].includes(slowHead)) await paused;
      return originalRun.apply(this, args);
    });
    const first = index.startForIds('full', undefined, true);
    const second = index.startForIds('duplicate', undefined, true);
    assert.equal(first.total, rows.length);
    assert.equal(second.total, first.total);
    await until(() => index.status('full').completed > 0);
    assert.equal(index.status('duplicate').completed, index.status('full').completed);
    assert.equal(index.status('full').state, 'running');
    index.cancel('duplicate');
    assert.equal(index.status('full').state, 'cancelled');
    release();
    const started = index.health().started;
    await delay(550);
    assert.equal(index.health().started, started);
    assert.ok(index.status('full').completed > 0);
    assert.ok(rows.every(workspace => index.summary(workspace).latestCommitAt));
  } finally { release(); await index.close(); await rm(root, { recursive: true, force: true }); }
});

test('opening the selector checks its visible rows without prefetching offscreen commits',async()=>{
 const f=await fixture(),{root,source,index}=f,cold=join(root,'cold');
 try{git(source,['worktree','add','-q','--detach',cold,'HEAD']);const rows=[row('main',source),row('cold',cold)];index.reconcileWorkspaces(rows);
  index.view({viewId:'panel',sequence:1,selectedWorkspaceId:'main',visibleWorkspaceIds:['main'],selectorOpen:true});await until(()=>index.health().started===1&&index.health().jobs===0);
  const before=index.health();f.advance(60000);git(cold,['commit','--allow-empty','-qm','offscreen change'],'2026-01-01T00:01:00Z');
  index.view({viewId:'panel',sequence:2,selectedWorkspaceId:'main',visibleWorkspaceIds:['main'],selectorOpen:true});await delay(100);assert.equal(index.health().headChecks,before.headChecks);assert.equal(index.summary(rows[1]).latestCommitAt,null);
  index.view({viewId:'panel',sequence:3,selectedWorkspaceId:'main',visibleWorkspaceIds:['cold'],selectorOpen:true});await until(()=>Date.parse(index.summary(rows[1]).latestCommitAt||'')===now+60000);assert.equal(index.health().fullScan,null);
 }finally{await index.close();await rm(root,{recursive:true,force:true});}
});

test('reopening a visible scope revalidates once and status heartbeats do not start more work',async()=>{
 const f=await fixture(),{root,source,index}=f,workspace=row('visible',source);
 try{index.reconcileWorkspaces([workspace]);index.view({viewId:'panel',sequence:1,visibleWorkspaceIds:['visible'],selectorOpen:true});await until(()=>index.health().started===1&&index.health().jobs===0);
  const before=index.health();for(let sequence=2;sequence<6;sequence++){f.advance(2000);index.view({viewId:'panel',sequence,visibleWorkspaceIds:['visible'],selectorOpen:true});}await delay(100);assert.equal(index.health().headChecks,before.headChecks);
  git(source,['commit','--allow-empty','-qm','return to view'],'2026-01-01T00:01:00Z');index.view({viewId:'panel',sequence:6,visibleWorkspaceIds:['visible'],selectorOpen:true,selectorSequence:1});index.view({viewId:'panel',sequence:5,selectorOpen:false});await until(()=>Date.parse(index.summary(workspace).latestCommitAt||'')===now+60000);
  const finished=index.health();index.view({viewId:'panel',sequence:7,visibleWorkspaceIds:['visible'],selectorOpen:true,selectorSequence:2});await delay(100);assert.equal(index.health().headChecks,finished.headChecks,'rapid reopening reuses verified HEADs');
 }finally{await index.close();await rm(root,{recursive:true,force:true});}
});

test('finished HEAD probes drain a bounded queue without waiting for the next periodic tick', async t => {
  const f = await fixture();
  const { root, source, index } = f;
  const ticks: Array<() => void> = [];
  t.mock.method(globalThis, 'setInterval', (callback: () => void) => {
    ticks.push(callback);
    return { unref() {} };
  });
  try {
    const rows = [row('main', source)];
    for (let i = 0; i < 32; i++) {
      const path = join(root, 'queued-' + i);
      git(source, ['worktree', 'add', '--no-checkout', '-q', '--detach', path, 'HEAD']);
      rows.push(row('queued-' + i, path));
    }
    index.reconcileWorkspaces(rows);
    index.startForIds('bounded', undefined, false);
    assert.equal(ticks.length, 0, 'no periodic scheduler is installed');
    // A periodic poll is not required for every batch of an already queued scan.
    await until(() => index.status('bounded').state === 'complete');
    assert.equal(index.status('bounded').completed, rows.length);
    assert.ok(index.health().maxHeadRunning <= 4);
    assert.ok(index.health().maxGitRunning <= 2);
    assert.ok(index.health().gitCommands < rows.length / 2, 'shared commit dates are still reused');
  } finally { await index.close(); await rm(root, { recursive: true, force: true }); }
});

test('a failed visible probe waits for the next demand instead of scheduling a retry',async()=>{
 const f=await fixture(),{root,source,index}=f,workspace=row('main',source);
 try{index.reconcileWorkspaces([workspace]);await rename(join(source,'.git'),join(source,'broken.git'));index.view({viewId:'panel',sequence:1,selectedWorkspaceId:'main'});await until(()=>index.summary(workspace).latestCommitState==='partial');const before=index.health();f.advance(3600000);await delay(100);assert.equal(index.health().started,before.started);
  await rename(join(source,'broken.git'),join(source,'.git'));index.view({viewId:'panel',sequence:2,selectedWorkspaceId:'main',refresh:true});await until(()=>index.summary(workspace).latestCommitState==='ready');
 }finally{await index.close();await rm(root,{recursive:true,force:true});}
});

test('a commit between quick selector openings is published once after reuse expires, without a watcher event', async () => {
  const f = await fixture(), {root,source,index} = f;
  const selected = row('selected',source);
  const view = (sequence:number, selectorSequence:number) => index.view({
    viewId:'quick',sequence,selectorSequence,selectedWorkspaceId:'selected',visibleWorkspaceIds:['selected'],selectorOpen:true,
  });
  try {
    index.reconcileWorkspaces([selected]);
    view(1,1);
    await until(()=>index.health().jobs===0 && !!index.summary(selected).latestCommitAt);
    const checked = index.health().headChecks;
    git(source,['commit','--allow-empty','-qm','changed while switching'],'2026-01-01T00:01:00Z');
    f.advance(300);
    const rapid = view(2,2);
    assert.equal(index.health().headChecks,checked);
    assert.equal(rapid.recheckAfterMs,1_200);
    assert.equal(rapid.demandScan?.total,0,'the warm result remains immediately usable');
    f.advance(1_201);
    const pending = view(3,2);
    assert.equal(pending.recheckAfterMs,undefined);
    assert.equal(pending.demandScan?.state,'running','one follow-up must catch the edit even if watcher delivery is late');
    await until(()=>Date.parse(index.summary(selected).latestCommitAt||'')===now+60_000);
    const after = index.health().headChecks;
    f.advance(3_000);
    assert.equal(view(4,2).demandScan?.state,'complete');
    await delay(80);
    assert.equal(index.health().headChecks,after,'a settled selector must stay idle');
  } finally {
    await index.close();
    await rm(root,{recursive:true,force:true});
  }
});
