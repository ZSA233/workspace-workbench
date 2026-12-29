import test from 'node:test';
import assert from 'node:assert/strict';
import {associationRosterChanged,filterSessionWorkspaces,sessionWorkspaceRows,sessionRosterStamp} from '../client/session-workspace-order.ts';
import {sortWorkspacesForAttention,type WorkspaceSummary} from '../client/model.ts';
import type {WorkspaceAnalysis} from '../shared/organizer.ts';

const summary=(id:string,fields:Partial<WorkspaceSummary>={}):WorkspaceSummary=>({
  id,instanceKey:id+':one',description:'',state:'active',repositoryCount:1,
  dirty:false,dirtyRepositoryCount:0,unpushed:false,blockerCount:0,claim:null,
  latestCommitState:'ready',latestCommitAt:'2026-11-01T00:00:00Z',...fields,
});
const analysis=(id:string,fields:Partial<WorkspaceAnalysis['material']>={}):WorkspaceAnalysis=>({
  key:id+':one',title:id,brief:'',items:[],
  material:{workspaceId:id,instance:id+':one',name:id,createdAt:'2026-11-01T00:00:00Z',
    activityAt:'2026-11-01T00:00:00Z',taskBrief:'',fingerprint:'checked',evidence:[],
    repositories:[],state:'pending',complete:true,...fields},
});

test('session associations put new unchecked work first, then recent working edits and commits',()=>{
  const records=[
    analysis('old'),analysis('new-unchecked',{fingerprint:'',state:'unknown',createdAt:'2026-12-09T10:00:00Z'}),
    analysis('recent-commit',{activityAt:'2026-12-08T12:00:00Z'}),
    analysis('recent-file',{activityAt:'2026-12-09T09:00:00Z'}),
    analysis('old-unchecked',{fingerprint:'',state:'unknown'}),
  ];
  const roster=records.map(w=>summary(w.material.workspaceId));
  const rows=sessionWorkspaceRows(records.map(w=>w.key),records,roster);
  assert.deepEqual(rows.map(w=>w.id),['new-unchecked','old-unchecked','recent-file','recent-commit','old']);
  assert.equal(rows[0].changedAt,'2026-12-09T10:00:00.000Z');
  assert.equal(rows[2].changedAt,'2026-12-09T09:00:00.000Z');
  assert.equal(rows[2].latestCommitAt,'2026-11-01T00:00:00Z','file activity need not create a commit');
  assert.equal(rows[2].analysis,records[3]);assert.deepEqual(records.map(w=>w.material.workspaceId),['old','new-unchecked','recent-commit','recent-file','old-unchecked']);
});

test('checking or selecting an old association does not promote it; a later real change does',()=>{
  const records=[analysis('old'),analysis('new',{activityAt:'2026-12-08T00:00:00Z'})];
  const roster=[summary('old',{lastUsedAt:'2026-12-09T12:00:00Z',observedAt:'2026-12-09T12:00:00Z',latestCommitObservedAt:'2026-12-09T12:00:00Z'}),summary('new')];
  records[0].material.repositories=[{repositoryId:'repo',repoPath:'.',productionRef:'main',state:'pending',covered:0,pending:1,uncertain:0,dirty:false,observedAt:'2026-12-09T12:00:00Z'}];
  assert.deepEqual(sessionWorkspaceRows(records.map(w=>w.key),records,roster).map(w=>w.id),['new','old']);
  records[0].material.activityAt='2026-12-09T11:00:00Z';
  assert.deepEqual(sessionWorkspaceRows(records.map(w=>w.key),records,roster).map(w=>w.id),['old','new']);
});

test('a lagging roster uses saved creation/activity, and reused IDs cannot borrow the old instance',()=>{
  const old=analysis('reused'),fresh=analysis('fresh',{fingerprint:'',createdAt:'2026-12-09T10:00:00Z',state:'unknown'});
  const rows=sessionWorkspaceRows([old.key,fresh.key,fresh.key],[old,fresh],[summary('reused',{instanceKey:'reused:two'})]);
  assert.deepEqual(rows.map(w=>w.id),['fresh']);assert.equal(rows[0].needsVerification,true);
  assert.equal(rows[0].createdAt,'2026-12-09T10:00:00Z');
  assert.equal(rows[0].inRoster,false);
  assert.equal(sessionWorkspaceRows([fresh.key],[fresh],[summary('fresh')])[0].inRoster,true);
});

test('selector attention order handles pending cached dates, checked empty repositories and stable ties',()=>{
  const rows=[
    summary('checked',{latestCommitAt:'2026-12-09T10:00:00Z'}),
    summary('unknown-old',{latestCommitState:'unknown',latestCommitAt:null,createdAt:'2026-11-01T00:00:00Z'}),
    summary('new',{latestCommitState:'unknown',latestCommitAt:null,createdAt:'2026-12-09T09:00:00Z'}),
    summary('pending',{latestCommitState:'pending',latestCommitAt:'2026-12-08T00:00:00Z'}),
    summary('checked-empty',{latestCommitAt:null,createdAt:'2026-12-09T12:00:00Z'}),
  ];
  assert.deepEqual(sortWorkspacesForAttention(rows).map(w=>w.id),['new','pending','unknown-old','checked-empty','checked']);
  const ties=[summary('b'),summary('a')];assert.deepEqual(sortWorkspacesForAttention(ties).map(w=>w.id),['a','b']);
  assert.deepEqual(rows.map(w=>w.id),['checked','unknown-old','new','pending','checked-empty']);
});

test('an unchecked association moves into its true activity position after verification, not to check time',()=>{
 const pending=analysis('pending',{fingerprint:'',state:'unknown',createdAt:'2026-11-01T00:00:00Z'});
 const recent=analysis('recent',{activityAt:'2026-12-09T10:00:00Z'}),records=[recent,pending],roster=[summary('pending'),summary('recent')];
 assert.equal(sessionWorkspaceRows(records.map(w=>w.key),records,roster)[0].id,'pending');
 pending.material.fingerprint='verified';pending.material.state='deployed';pending.productionCheckedAt='2026-12-09T12:00:00Z';
 assert.deepEqual(sessionWorkspaceRows(records.map(w=>w.key),records,roster).map(w=>w.id),['recent','pending']);
});

test('only association membership/instance changes invalidate demand; sorting and checks do not',()=>{
 const roster=[summary('a'),summary('b')],stamp=sessionRosterStamp(roster);
 assert.equal(sessionRosterStamp([roster[1],roster[0]]),stamp);
 assert.equal(sessionRosterStamp(roster.map(w=>({...w,latestCommitState:'pending',latestCommitObservedAt:'2026-12-09T12:00:00Z'}))),stamp);
 assert.notEqual(sessionRosterStamp([...roster,summary('c')]),stamp);
 assert.notEqual(sessionRosterStamp([summary('a',{instanceKey:'a:two'}),roster[1]]),stamp);
});

test('retired associations stay below live work, never adopt a replacement and only a membership change refreshes the selector',()=>{
  const retired={...analysis('archive'),retired:{at:'2026-12-26T08:00:00Z'}};
  const active=analysis('active'),keys=[retired.key,active.key];
  const rows=sessionWorkspaceRows(keys,[retired,active],[]);
  assert.deepEqual(rows.map(r=>[r.id,r.state]),[['active','active'],['archive','removed']]);
  assert.equal(sessionWorkspaceRows(keys,[retired,active],[summary('archive',{instanceKey:'archive:replacement'})]).length,1);
  assert.notEqual(sessionRosterStamp([summary('archive')]),sessionRosterStamp([summary('archive',{state:'removed'})]));
  const view={targetId:'session',revision:'1',workspaces:rows.map(r=>({
    id:r.id,name:r.id,key:r.analysis.key,linked:true,retired:r.state==='removed',
  }))};
  assert.equal(associationRosterChanged(view,[]),true);
  assert.equal(associationRosterChanged(view,[summary('active')]),false);
  assert.equal(associationRosterChanged(view,[summary('active'),summary('archive')]),true);
  assert.equal(associationRosterChanged(view,[summary('active'),summary('archive',{state:'removed'})]),false);
  assert.equal(associationRosterChanged(view,[summary('active',{instanceKey:'active:replacement'})]),true);
});

test('filtering a large session preserves association identity, order and the original scope', () => {
  const rows = Array.from({length:21}, (_, i) => analysis('stats-'+i));
  rows[1].material.name = '按小时查询';
  rows[2].manual = true;
  rows[2].title = '人工设置的标题';
  rows[3].retired = {historyOnly:true};
  const list = sessionWorkspaceRows(rows.map(r=>r.key),rows,[]);
  const before = list.map(r=>r.id);
  assert.strictEqual(filterSessionWorkspaces(list, '  '), list);
  assert.deepEqual(filterSessionWorkspaces(list, ' STATS-2 ').map(r=>r.id), before.filter(id=>id.startsWith('stats-2')));
  assert.equal(filterSessionWorkspaces(list, '小时')[0].id, 'stats-1');
  assert.equal(filterSessionWorkspaces(list, '设置')[0].id, 'stats-2');
  assert.equal(filterSessionWorkspaces(list, 'stats-3')[0].state, 'removed');
  assert.equal(filterSessionWorkspaces(list, 'absent').length, 0);
  assert.deepEqual(list.map(r=>r.id), before);
});
