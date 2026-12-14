import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { tableSettingsUrl } from '../shared/group-settings.ts';
import { ArchiveRequirements } from '../server/archive-requirements.ts';
import { ArchiveServiceError, CommunicationsConnection } from '../server/communications-connection.ts';
import { waitForStatus } from '../server/status-wait.ts';
import { requirementContexts } from '../server/requirement-contexts.ts';
import { ProjectResources } from '../server/project-resources.ts';
import { rejectedStatusWrite, RequirementUpdates } from '../server/requirement-updates.ts';
import { ArchiveTopics } from '../server/archive-topics.ts';
import { TopicMaterials } from '../server/topic-materials.ts';
import {
  selectedRequirement,
  changeRequirementPart,
  sendableRequirements,
  toggleRequirementRows,
} from '../client/requirement-selection.ts';
import {
  requirementBindingSchema,
  requirementKey,
  requirementRef,
} from '../shared/extensions/project-communications/requirements.ts';
import { topicActionSchema } from '../shared/extensions/project-communications/topics.ts';
import {
  commonNoticeGroups,
  defaultInstructions,
  defaultStatuses,
  matchFields,
  templateFields,
  type ProjectAction,
  type ResourcePublication,
  type ResourceGrant,
  type TableAccessSummary,
  type ResourceReceipt,
  type ResourceDiscovery,
  type NoticePreview,
  type Transition,
} from '../shared/extensions/project-communications/project-resources.ts';
import { startArchiveFixture } from './helpers/archive-service.ts';

const account = { sourceId: 'dingtalk:fixture', sourceAccountId: 'account-a' };
function resource(id: string): ResourcePublication {
  return {
    ...account,
    id,
    name: '项目需求',
    targetId: 'base',
    tableId: id,
    revision: 0,
    enabled: true,
    fieldMap: { description: 'description', status: 'status', attachments: 'attachments', notes: 'notes' },
    statuses: defaultStatuses,
    preserveAccess: true,
    instructions: defaultInstructions,
    skillVersion: '1.0.0',
  };
}
function grants(): ResourceGrant[] {
  return [
    { channelId: 'feedback', operations: ['read', 'notify'] },
    { channelId: 'shared', operations: ['read'] },
  ];
}
async function setup(t: import('node:test').TestContext) {
  const fixture = await startArchiveFixture();
  fixture.project.enabled = true;
  const root = mkdtempSync(join(tmpdir(), 'wb-project-resources-'));
  const conn = new CommunicationsConnection(
    { endpoint: fixture.url, projectId: 'fixture', libraryId: 'default' },
    () => fixture.token,
  );
  const archive = new ArchiveRequirements(conn, root, 'local');
  const resources = new ProjectResources(archive, () => {});
  t.after(async () => {
    conn.close();
    await fixture.close();
    rmSync(root, { recursive: true, force: true });
  });
  async function run<T = ResourceReceipt>(value: ProjectAction) {
    return (await resources.run(topicActionSchema.parse(value) as ProjectAction)) as T;
  }
  const publish = async (item: ResourcePublication) => {
    const response = await run({ action: 'requirements.publish', resource: item, requestId: randomUUID() });
    assert.equal(response.state, 'verified');
    return await archive.source();
  };
  return { ...fixture, root, conn, archive, resources, run, publish };
}

test('table permissions link keeps the gateway prefix and never forwards credentials or arbitrary queries', () => {
  const config = {
    endpoint: 'http://127.0.0.1:6000',
    projectId: 'sample',
    libraryId: 'A&B /1',
    publicUrl: 'https://site.example/prefix/communications',
  };
  const link = tableSettingsUrl(config, 'wb_abc')!;
  assert.equal(link, 'https://site.example/prefix/communications/?settings=robot&library=A%26B+%2F1&bindingId=wb_abc');
  for (const publicUrl of [
    undefined,
    'https://user:secret@site.example/',
    'https://site.example/base?auth=x',
    'https://site.example/base#auth',
    'http://site.example/',
  ]) {
    assert.equal(tableSettingsUrl({ ...config, publicUrl }, 'wb_abc'), undefined);
  }
  assert.equal(tableSettingsUrl(config, 'wb_abc&auth=val'), undefined);
});

test('a fresh capability check blocks a destructive empty list on unsupported endpoints, including after downgrade', async (t) => {
  const { archive, run, publish, requirements, state, project } = await setup(t);
  const source = await publish(resource('roll'));
  const live = requirements.bindings.at(-1)!;
  live.groupGrants = grants();
  const edit = {
    action: 'requirements.publish' as const,
    resource: { ...resource(source.id), revision: source.revision },
    requestId: randomUUID(),
  };
  assert.equal((await archive.sources()).accessPolicyVersion, 1);
  state.requests.length = 0;
  for (const version of [undefined, 0, 2]) {
    requirements.accessPolicyVersion = version;
    assert.equal((await archive.source()).fingerprint, source.fingerprint);
    await assert.rejects(run(edit), /project_access_upgrade_required/);
    await assert.rejects(
      run({ action: 'requirements.provision', ...account, name: 'x', tableName: 't', requestId: randomUUID() }),
      /project_access_upgrade_required/,
    );
  }
  assert.deepEqual(live.groupGrants, grants());
  assert.equal(state.requests.filter((r) => r.method === 'POST').length, 0);
  assert.equal(project.provisions, 0);
  requirements.accessPolicyVersion = 1;
  project.rejectPublication = true;
  const conflict = await run(edit);
  assert.equal(conflict.state, 'failed');
  assert.equal(conflict.submissionState, 'not_submitted');
  assert.equal(conflict.error, 'project_access_conflict');
  assert.equal((await run(edit)).state, 'failed');
  assert.equal(project.publications.length, 2);
});

test('publish only changes business configuration, preserves concurrent grants and recovers by original publication GET', async (t) => {
  const { archive, run, project, requirements, root, conn, state } = await setup(t);
  const attempt = {
    ...resource('shared'),
    groupGrants: grants(),
    directGrants: [{ userId: 'unsolicited' }],
    accessRevision: 42,
  };
  const receipt = await run({ action: 'requirements.publish', resource: attempt, requestId: randomUUID() });
  assert.equal(receipt.state, 'verified');
  const source = await archive.source();
  const item = requirements.bindings.at(-1)!;
  assert.deepEqual([item.groupGrants, item.directGrants], [[], []]);
  const ref = { bindingId: item.id, fingerprint: source.fingerprint };
  const access = { action: 'requirements.access' as const, ...ref };
  const empty = await run<TableAccessSummary>(access);
  assert.deepEqual([empty.groups, empty.direct], [[], []]);
  item.groupGrants = grants();
  item.accessRevision = 1;
  item.directGrants = [{ userId: 'user', botId: 'robot', operations: ['read'] }];
  const summary = await run<TableAccessSummary>(access);
  assert.equal(summary.accessRevision, 1);
  assert.equal(summary.groups.length, 2);
  assert.equal(summary.direct[0].label, '小林');
  assert.equal('directGrants' in (await archive.source()), false);
  const update = {
    action: 'requirements.publish' as const,
    resource: { ...attempt, revision: source.revision, name: 'changed' },
    requestId: randomUUID(),
  };
  project.loseNext = true;
  assert.equal((await run(update)).state, 'uncertain');
  for (const request of project.publications) {
    assert.equal(request.preserveAccess, true);
    assert.deepEqual(request.groupGrants, []);
    assert.equal('directGrants' in request || 'accessRevision' in request, false);
  }
  const now = requirements.bindings.at(-1)!;
  assert.equal(now.revision, 2);
  assert.deepEqual(now.groupGrants, grants());
  assert.deepEqual(now.directGrants, item.directGrants);
  now.groupGrants = grants().slice(1);
  now.accessRevision = 2;
  state.requests.length = 0;
  const restarted = new ProjectResources(new ArchiveRequirements(conn, root, 'local'), () => {});
  const recovered = (await restarted.run({
    action: 'resources.receipt',
    requestId: update.requestId,
  })) as ResourceReceipt;
  assert.equal(recovered.state, 'verified');
  assert.equal(project.publications.length, 2);
  assert.ok(state.requests.every((r) => r.method === 'GET'));
  const next = await archive.source();
  assert.equal(next.fingerprint, recovered.fingerprint);
  assert.notEqual(next.fingerprint, source.fingerprint);
  assert.equal(next.accessRevision, 2);
  assert.deepEqual(next.groupGrants, now.groupGrants);
  await assert.rejects(run(access), /requirement_source_changed/);
});

test('legacy table, frozen selections and history survive access changes, but not changed accounts or live revocation', async (t) => {
  const { archive, requirements, conn, root, run, state, project } = await setup(t);
  const live = requirements.bindings[0];
  live.groupGrants = grants();
  live.fieldMap.context = 'old_origin';
  const before = requirementBindingSchema.parse(live);
  assert.equal(before.fieldMap.context, 'old_origin');
  const old = { ...before, fingerprint: createHash('sha256').update(JSON.stringify(before)).digest('hex') };
  archive.remember(old, 0);
  const { materialId: ignored, ...body } = (await archive.list({ query: '', status: '' })).items[0];
  const legacy = archive.copies.identify({ ...body, source: old });
  const selection = selectedRequirement(legacy).selection;
  const ref = requirementRef(legacy);
  const restart = new ArchiveRequirements(conn, root, 'local');
  live.groupGrants = grants().reverse();
  live.accessRevision = 6;
  assert.equal((await restart.source()).fingerprint, ref.fingerprint);
  // Switch away and come back after the CS-only policy changed.
  const other = { ...live, id: 'second', tableId: 'second' };
  requirements.bindings.push(other);
  const otherSource = (await restart.sources()).items.find((s) => s.id === other.id)!;
  await restart.bind(otherSource, 1);
  await restart.bind((await restart.sources()).items.find((s) => s.id === ref.bindingId)!, 2);
  assert.equal((await restart.source()).fingerprint, ref.fingerprint);
  assert.equal((await restart.withContexts(ref, selection.materialId)).tableMaterialId, legacy.materialId);
  assert.equal((await restart.capture(selection)).materialId, legacy.materialId);
  const current = await restart.read(ref);
  assert.equal(current.source.groupGrants, undefined);
  assert.equal(current.source.accessRevision, undefined);
  const preview = await run<NoticePreview>({
    action: 'requirements.previewNotice',
    records: [ref],
    channelId: 'feedback',
  });
  const notice = { action: 'requirements.notify' as const, preview, requestId: randomUUID() };
  project.summaryOffline = true;
  await assert.rejects(run(notice), /notice_check_failed/);
  project.summaryOffline = false;
  project.summaryOverrides = {
    groups: [{ channelId: 'feedback', operations: ['read', 'notify'], active: false, reason: '机器人已变更' }],
  };
  await assert.rejects(run(notice), /notification_denied/);
  project.summaryOverrides = {};
  live.groupGrants = [];
  live.accessRevision++;
  assert.deepEqual(await run({ action: 'requirements.noticeGroups', records: [ref] }), []);
  await assert.rejects(run(notice), /notification_denied/);
  assert.equal(project.notifications, 0);
  assert.equal(state.requests.filter((r) => r.url.endsWith('/notifications')).length, 0);
  assert.equal((await restart.read(ref)).materialId, current.materialId);
  assert.equal((await restart.source()).fingerprint, ref.fingerprint);
  requirements.deny = true;
  await assert.rejects(restart.assertMany([selection]), /capability_account_revoked/);
  await assert.rejects(restart.capture(selection), /capability_account_revoked/);
  requirements.deny = false;
  live.sourceAccountId = 'another';
  await assert.rejects(restart.capture(selection), /source_changed/);
});

test('summary requires a current binding, version and live account; no secrets or stale targets', async (t) => {
  const { project, publish, requirements, run, archive } = await setup(t);
  const current = await publish(resource('s'));
  const item = requirements.bindings.at(-1)!;
  item.accessRevision = 8;
  item.groupGrants = grants();
  const ref = { bindingId: current.id, fingerprint: current.fingerprint };
  const access = { action: 'requirements.access' as const, ...ref };
  for (const overrides of [{ bindingId: 'else' }, { bindingRevision: 99 }, { accessRevision: 7 }, { enabled: false }]) {
    project.summaryOverrides = overrides;
    await assert.rejects(run(access), /project_access_changed/);
  }
  project.summaryOverrides = {
    secret: 'test-only',
    groups: [
      { channelId: 'a', operations: ['read'], memberIds: null, active: false, reason: '暂不可用', token: 'hidden' },
    ],
  };
  const summary = await run<TableAccessSummary>(access);
  assert.equal(summary.groups[0].reason, '暂不可用');
  assert.equal('secret' in summary || 'token' in summary.groups[0], false);
  project.summaryOffline = true;
  await assert.rejects(run(access), /service_unavailable/);
  item.enabled = false;
  await assert.rejects(run(access), /source_changed/);
  assert.equal((await archive.sources()).selected, undefined);
});

test('smart matching retains custom columns, leaves ambiguity open, does not require a title', () => {
  const fields = templateFields.map((field) => ({ ...field, id: field.key }));
  assert.deepEqual(Object.keys(matchFields(fields).mapping).sort(), [
    'attachments',
    'createdAt',
    'description',
    'notes',
    'priority',
    'reporter',
    'status',
    'title',
  ]);
  const matched = matchFields([
    { name: '问题描述', type: 'richText', id: 'a' },
    { name: '正文', type: 'text', id: 'b' },
    { name: '状态', id: 'c', type: 'singleSelect' },
    { name: '附件', type: 'text', id: 'd' },
  ]);
  assert.deepEqual(matched.mapping, { status: 'c' });
  assert.deepEqual(matched.ambiguous, ['description']);
  assert.equal(matchFields(fields, { description: 'notes' }).mapping.description, 'notes');
  assert.deepEqual(
    commonNoticeGroups([
      { ...account, groupGrants: grants() },
      { ...account, sourceAccountId: 'b', groupGrants: grants() },
    ]),
    [],
  );
});

test('legacy source columns cannot be recommended or offered as business fields', () => {
  const fields = [
    { id: 'retired', name: '需求说明', type: 'richText' },
    { id: 'old', name: '来源上下文', type: 'attachment' },
    { id: 'original', name: '原话', type: 'text' },
    { id: 'state', name: '状态', type: 'singleSelect' },
  ];
  const result = matchFields(fields, { context: 'retired' });
  assert.deepEqual(result.mapping, { status: 'state' });
  assert.deepEqual(
    result.fields.map((f) => f.id),
    ['original', 'state'],
  );
  assert.deepEqual(matchFields(fields.slice(1)).mapping, { status: 'state' });
});

test('retired column is optional on the platform, retained only on the original binding and never written to rows', async (t) => {
  const { archive, requirements, project, run, state, conn, root } = await setup(t);
  const base = resource('legacy');
  const binding = {
    ...base,
    kind: 'table' as const,
    projectKey: archive.projectKey,
    libraryId: 'default',
    revision: 1,
    fieldMap: { ...base.fieldMap, context: 'retired' },
  };
  requirements.bindings.push(binding);
  const source = (await archive.sources()).items.find((s) => s.id === base.id)!;
  await archive.bind(source, 0); // the mapped legacy column is read-only
  const row = (await archive.list({ query: '', status: '' })).items[0];
  requirements.missingFields.add('retired');
  await archive.bind(source, 1);
  assert.equal((await archive.source()).fingerprint, source.fingerprint);
  const linked = await archive.withContexts(requirementRef(row), row.materialId);
  const message = linked.messages![0];
  const chosen = { ...selectedRequirement(linked).selection, messages: [message.key] };
  assert.equal((await archive.capture(chosen)).messages![0].key, message.key);
  assert.ok(state.requests.some((r) => r.url.endsWith('/capability-bindings/legacy/records/one/contexts')));
  const link = 'https://example.invalid/docs?context=manual';
  const create = await run({
    action: 'requirements.save',
    bindingId: source.id,
    fingerprint: source.fingerprint,
    requestId: randomUUID(),
    fields: { description: link, notes: link },
  });
  assert.equal(create.state, 'verified');
  assert.deepEqual(Object.keys(requirements.inputs[0]).sort(), [
    'bindingRevision',
    'description',
    'notes',
    'requestId',
  ]);
  assert.equal(requirements.inputs[0].description, link);
  await assert.rejects(
    run({
      action: 'requirements.publish',
      requestId: randomUUID(),
      resource: { ...base, revision: 1, fieldMap: { ...base.fieldMap, notes: 'retired' } },
    }),
    /capability_mapping_unavailable/,
  );
  const requestId = randomUUID();
  project.loseNext = true;
  assert.equal(
    (
      await run({
        action: 'requirements.publish',
        requestId,
        resource: { ...base, name: '新名称', revision: 1 },
      })
    ).state,
    'uncertain',
  );
  const restart = new ProjectResources(new ArchiveRequirements(conn, root, 'local'), () => {});
  const recovered = (await restart.run({ action: 'resources.receipt', requestId })) as ResourceReceipt;
  assert.equal(recovered.state, 'verified');
  assert.equal(project.publications.length, 1);
  assert.deepEqual(project.publications[0].fieldMap, binding.fieldMap);
  assert.equal(archive.aliases(await archive.source())[0].fingerprint, source.fingerprint);
  const next = { ...base, id: 'another', fieldMap: { ...base.fieldMap, context: 'retired' } };
  assert.equal(
    (await run({ action: 'requirements.publish', requestId: randomUUID(), resource: next })).state,
    'verified',
  );
  assert.deepEqual(project.publications[1].fieldMap, base.fieldMap);
  requirements.missingFields.add('description');
  await assert.rejects(
    archive.bind(await archive.source(), archive.choice().revision),
    /capability_mapping_unavailable/,
  );
});

test('local row selection covers all loaded rows, keeps hidden picks and never needs a file or a body', async (t) => {
  const { publish, archive, requirements, state } = await setup(t);
  await publish(resource('local'));
  const base = (await archive.list({ query: '', status: '' })).items[0];
  const rows = Array.from({ length: 30 }, (_, i) => ({ ...base, id: String(i) }));
  const empty = { ...base, id: 'empty', description: '', assets: [] };
  const key = requirementKey(requirementRef(rows[0]));
  const earlier = toggleRequirementRows({}, [rows[0], empty]);
  earlier[key].selection.editedText = '已编辑的副本';
  const count = state.requests.length;
  requirements.originals.clear();
  const all = toggleRequirementRows(earlier, rows);
  assert.equal(Object.keys(all).length, 31);
  assert.equal(Object.keys(sendableRequirements(all)).length, 30);
  assert.equal(all[key].selection.editedText, '已编辑的副本');
  assert.deepEqual(Object.keys(toggleRequirementRows(all, rows)), [requirementKey(requirementRef(empty))]);
  assert.equal(state.requests.length, count);
});

test('list snapshots cross plugin RPC instances and acquire originals only when needed, with no expansion', async (t) => {
  const { publish, archive, conn, state, root, requirements } = await setup(t);
  const oldHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = join(root, 'paseo');
  t.after(() => {
    if (oldHome) process.env.PASEO_HOME = oldHome;
    else delete process.env.PASEO_HOME;
  });
  await publish(resource('lazy'));
  const page = await archive.list({ query: '', status: '' });
  const [first, second] = page.items;
  const requests = state.requests;
  const later = new ArchiveRequirements(conn, root, 'local');
  const chosen = selectedRequirement(first);
  const ref = requirementRef(first);
  const key = requirementKey(ref);
  requests.length = 0;
  const detail = await later.withContexts(ref, first.materialId);
  assert.equal(requests.length, 2);
  assert.equal(detail.tableMaterialId, first.materialId);
  const next = changeRequirementPart({ [key]: chosen }, detail, 'message:' + detail.messages![0].key)[key];
  assert.equal(next.requirement.materialId, detail.materialId);
  assert.deepEqual(next.selection.assets, chosen.selection.assets);
  assert.equal(next.selection.messages?.length, 1);
  assert.equal('messages' in chosen.selection, false);
  await assert.rejects(later.withContexts(requirementRef(second), first.materialId), /snapshot_expired/);
  const selections = [chosen.selection, selectedRequirement(second).selection];
  requirements.records[0].descriptionText = '后来的修改';
  requests.length = 0;
  const queue = new TopicMaterials(root, 'scope', later);
  const result = await queue.preview(new ArchiveTopics(conn), 'workspace', 'target', [], undefined, {
    requirementSelections: selections,
  });
  assert.ok(result.text.includes(first.description));
  assert.ok(!result.text.includes('后来的修改'));
  assert.equal(requests.filter((r) => r.url.endsWith('/capability-bindings')).length, 1);
  assert.equal(requests.filter((r) => r.url.includes('/contexts')).length, 0);
  assert.equal(requests.filter((r) => r.url.includes('/attachments/')).length, 4);
  assert.equal(result.requirements?.length, 2);
  requirements.deny = true;
  let calls = 0;
  await assert.rejects(
    queue.send(
      result.id,
      'target',
      async () => {
        calls++;
        return { delivery: 'accepted' };
      },
      undefined,
      (refs) => later.assertMany(refs),
    ),
    /revoked/,
  );
  assert.equal(calls, 0);
});

test('an evicted list snapshot can only be recovered from the identical current version', async (t) => {
  const { publish, archive, root, requirements, url, token } = await setup(t);
  await publish(resource('evicted'));
  const { items } = await archive.list({ query: '', status: '' });
  const next = new CommunicationsConnection({ endpoint: url, projectId: 'fixture', libraryId: 'default' }, () => token);
  t.after(() => next.close());
  const worker = new ArchiveRequirements(next, root, 'local');
  requirements.records[0].descriptionText = '改动后的版本';
  await assert.rejects(worker.capture(selectedRequirement(items[0]).selection), /snapshot_expired/);
  assert.equal((await worker.capture(selectedRequirement(items[1]).selection)).materialId, items[1].materialId);
});

test('thumbnails coalesce in-flight row checks, reuse table originals with context, and recheck later', async (t) => {
  const { publish, archive, state, requirements } = await setup(t);
  await publish(resource('photos'));
  const first = (await archive.list({ query: '', status: '' })).items[0];
  const { selection } = selectedRequirement(first);
  const photo = (id: string) => archive.asset({ ...selection, body: false, assets: [] }, id);
  state.requests.length = 0;
  await Promise.all([...selection.assets, selection.assets[0]].map(photo));
  assert.equal(state.requests.filter((r) => r.url.endsWith('/capability-bindings')).length, 1);
  assert.equal(state.requests.filter((r) => r.url.endsWith('/requirements/one')).length, 1);
  assert.equal(state.requests.filter((r) => r.url.includes('/attachments/')).length, 2);
  const context = await archive.withContexts(requirementRef(first), first.materialId);
  requirements.originals.clear();
  await archive.capture(selectedRequirement(context).selection);
  assert.equal(state.requests.filter((r) => r.url.includes('/attachments/')).length, 2);
  requirements.deny = true;
  await assert.rejects(photo(selection.assets[0]), /revoked/);
});

test('status-only writes use the displayed digest, one catalog per batch, one write and fresh readback per row', async (t) => {
  const { publish, archive, state, requirements } = await setup(t);
  await publish(resource('status-batch'));
  const { items } = await archive.list({ query: '', status: '' });
  const records = items.map((row) => ({ ...requirementRef(row), expectedDigest: row.contentDigest }));
  const requestId = randomUUID();
  const action = topicActionSchema.parse({ action: 'requirements.update', records, status: '已上线', requestId });
  assert.equal(action.action, 'requirements.update');
  const updates = new RequirementUpdates(archive);
  requirements.originals.clear();
  state.requests.length = 0;
  const result = await updates.update(action.records, action.status, requestId);
  assert.equal(result.state, 'verified');
  assert.deepEqual(
    state.requests.map((r) => r.method),
    ['GET', 'PUT', 'GET', 'PUT', 'GET'],
  );
  assert.deepEqual(
    requirements.inputs.map((r) => r.expectedDigest),
    items.map((r) => r.contentDigest),
  );
  await updates.update(records, action.status, requestId);
  assert.equal(state.requests.length, 5);
  await assert.rejects(
    updates.update([{ ...records[0], expectedDigest: 'f'.repeat(64) }, records[1]], action.status, requestId),
    /identity_conflict/,
  );
  await assert.rejects(
    updates.update([records[0], { ...records[0], expectedDigest: 'a'.repeat(64) }], action.status, randomUUID()),
    /duplicate_requirement_selection/,
  );
});
test('provision, publication recovery and manual table settings keep old data and local following independent', async (t) => {
  const { run, project, archive, conn, root, requirements, publish } = await setup(t);
  const a = { action: 'requirements.discover' as const, url: 'https://alidocs.dingtalk.com/i/nodes/base', ...account };
  await assert.rejects(run({ ...a, url: 'https://invalid.example/i/nodes/base' }), /link_invalid/);
  await assert.rejects(run({ ...a, sourceAccountId: 'elsewhere' }), /account_revoked/);
  const { tables } = await run<ResourceDiscovery>(a);
  const detail = await run<ResourceDiscovery>({ ...a, tableId: tables[0].id });
  assert.equal(matchFields(detail.fields).mapping.description, 'description');
  const provision = {
    action: 'requirements.provision' as const,
    ...account,
    name: '新项目',
    tableName: '反馈',
    requestId: randomUUID(),
  };
  project.loseNext = true;
  assert.equal((await run(provision)).state, 'uncertain');
  const restart = new ProjectResources(new ArchiveRequirements(conn, root, 'local'), () => {});
  assert.equal(
    ((await restart.run({ ...provision, requestId: randomUUID() })) as ResourceReceipt).requestId,
    provision.requestId,
  );
  assert.equal((await run({ action: 'resources.receipt', requestId: provision.requestId })).fields?.length, 8);
  assert.deepEqual(
    project.provisionFields.map((f) => f.key),
    ['title', 'description', 'status', 'priority', 'notes', 'attachments', 'reporter', 'createdAt'],
  );
  assert.equal(project.provisions, 1);
  const input = { action: 'requirements.publish' as const, resource: resource('one'), requestId: randomUUID() };
  project.loseNext = true;
  assert.equal((await run(input)).state, 'uncertain');
  assert.equal((await run({ action: 'resources.receipt', requestId: input.requestId })).state, 'verified');
  const original = await archive.source();
  const other = await publish(resource('two'));
  assert.deepEqual((await archive.sources()).linked, ['one', 'two']);
  assert.equal((await new ArchiveRequirements(conn, root, 'else', 'another').sources()).items.length, 1);
  assert.deepEqual(conn.config.watchedGroups || [], []);
  assert.deepEqual(requirements.bindings[0].groupGrants, undefined);
  const revised = await publish({ ...resource('one'), revision: 1, skillVersion: '2' });
  assert.equal(archive.aliases(revised)[0].fingerprint, original.fingerprint);
  await assert.rejects(archive.source({ bindingId: 'one', fingerprint: original.fingerprint }), /source_changed/);
  assert.equal((await archive.source({ bindingId: 'two', fingerprint: other.fingerprint })).id, other.id);
});
test('create without title, edit with digest, bulk status-only and independent group summaries never replay an unknown send', async (t) => {
  const { run, publish, archive, project, requirements, state } = await setup(t);
  const source = await publish(resource('linked'));
  const ref = { bindingId: source.id, fingerprint: source.fingerprint };
  const create = await run({
    action: 'requirements.save',
    ...ref,
    requestId: randomUUID(),
    fields: { title: 'unmapped', description: '条目', notes: '详情' },
  });
  assert.equal(create.state, 'verified');
  assert.equal(requirements.inputs[0].title, undefined);
  const record = await archive.read({ ...ref, recordId: create.recordId! });
  const edit = {
    action: 'requirements.save' as const,
    ...requirementRef(record),
    expectedDigest: record.contentDigest,
    requestId: randomUUID(),
    fields: { description: '第二版', notes: '新详情' },
  };
  assert.equal((await run(edit)).state, 'verified');
  await assert.rejects(run({ ...edit, requestId: randomUUID() }), /edit_conflict/);
  const second = await publish(resource('other'));
  for (const binding of requirements.bindings.slice(1)) binding.groupGrants = grants();
  const records = [requirementRef(record), { bindingId: second.id, fingerprint: second.fingerprint, recordId: 'two' }];
  assert.equal((await new RequirementUpdates(archive).update(records, '待上线', randomUUID())).state, 'verified');
  assert.deepEqual(Object.keys(requirements.inputs[2]).sort(), [
    'bindingRevision',
    'expectedDigest',
    'requestId',
    'status',
  ]);
  assert.equal((await archive.read(records[0])).description, '第二版');
  assert.equal(project.notifications, 0);
  const preview = { action: 'requirements.previewNotice' as const, records, channelId: 'feedback' };
  await assert.rejects(run({ ...preview, channelId: 'shared' }), /notification_denied/);
  const draft = await run<NoticePreview>(preview);
  const edited = await run<NoticePreview>({ ...preview, text: '手动编辑' });
  assert.notEqual(edited.sha256, draft.sha256);
  const send = { action: 'requirements.notify' as const, preview: edited, requestId: randomUUID() };
  await assert.rejects(run({ ...send, preview: { ...edited, text: '偷换' } }), /preview_changed/);
  assert.equal(project.notifications, 0);
  project.holdNext = true;
  assert.equal((await run(send)).state, 'uncertain');
  assert.equal((await run({ ...send, requestId: randomUUID(), preview: draft })).requestId, send.requestId);
  await assert.rejects(run({ ...send, preview: draft }), /identity_conflict/);
  assert.equal((await run({ action: 'resources.receipt', requestId: send.requestId })).state, 'uncertain');
  project.operations.set(send.requestId, { requestId: send.requestId, state: 'verified', deliveryState: 'accepted' });
  assert.equal((await run({ action: 'resources.receipt', requestId: send.requestId })).deliveryState, 'accepted');
  assert.equal((await run({ ...send, requestId: randomUUID() })).requestId, send.requestId);
  assert.equal(project.notifications, 1);
  assert.equal(state.requests.filter((r) => r.url.endsWith('/notifications') && r.method === 'POST').length, 1);
  requirements.bindings.at(-1)!.groupGrants = [];
  await assert.rejects(run({ ...send, requestId: randomUUID() }), /notification_denied/);
});
test('TAPD uses live transition version and required fields, rejects read-only, recovers a lost reply by GET', async (t) => {
  const { run, project, state } = await setup(t);
  const { id: issueId, version: archived } = state.issues[0];
  const action = { action: 'issues.transitions' as const, issueId };
  const { version } = await run<Transition>(action);
  assert.notEqual(version, archived);
  const input = { action: 'issues.transition' as const, requestId: randomUUID(), issueId, version, status: 'resolved' };
  await assert.rejects(run({ ...input, version: archived }), /transition_changed/);
  await assert.rejects(run(input), /fields_required/);
  project.writable = false;
  await assert.rejects(run(input), /transition_changed/);
  project.writable = true;
  project.loseNext = true;
  assert.equal((await run({ ...input, fields: { 处理说明: '已修复' } })).state, 'uncertain');
  const result = await run({ action: 'resources.receipt', requestId: input.requestId });
  assert.equal(result.status, 'resolved');
  assert.equal(result.state, 'verified');
  assert.equal(project.transitions, 1);
});
test('record-only original messages and assets stay independent, frozen and re-authorized at handoff', async (t) => {
  const { publish, archive, requirements, root, conn } = await setup(t);
  const oldHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = join(root, 'paseo');
  t.after(() => {
    if (oldHome) process.env.PASEO_HOME = oldHome;
    else delete process.env.PASEO_HOME;
  });
  const source = await publish(resource('test'));
  const ref = { bindingId: source.id, fingerprint: source.fingerprint, recordId: 'one' };
  const row = await archive.read(ref, true);
  assert.equal(row.messages?.length, 1);
  const chosen = selectedRequirement(row),
    key = requirementKey(ref);
  assert.equal(chosen.selection.assets.length, 2);
  const msg = row.messages![0];
  let basket = changeRequirementPart({ [key]: chosen }, row, 'message:' + msg.key);
  assert.equal(basket[key].selection.assets.length, 2);
  const image = row.assets.find((a) => a.messageKey === msg.key)!;
  basket = changeRequirementPart(basket, row, image.id);
  const selection = { ...basket[key].selection, editedText: '正文副本', messageEdits: { [msg.key]: '原话副本' } };
  await archive.capture(selection);
  const materials = new TopicMaterials(root, 'scope', archive);
  const preview = await materials.preview(new ArchiveTopics(conn), 'workspace', 'target', [], undefined, {
    requirementSelections: [selection],
  });
  assert.match(preview.text, /正文副本/);
  assert.match(preview.text, /原话副本/);
  assert.ok(!preview.text.includes(msg.text));
  assert.equal(preview.assets.length, 3);
  assert.equal(archive.saved(selection).messages?.[0].text, msg.text);
  await materials.send(
    preview.id,
    'target',
    async () => ({ delivery: 'accepted' }),
    undefined,
    async (refs) => {
      await Promise.all(refs.map((r) => archive.assertReadable(r)));
    },
  );
  const history = materials.history(ref).items[0];
  assert.equal(history.selected.requirement.messages?.[0].text, '原话副本');
  assert.equal(history.selected.requirement.assets.length, 3);
  assert.equal(history.preview.text, '');
  const wider = new ArchiveTopics(conn);
  await assert.rejects(
    wider.groupContext({ sourceId: account.sourceId, channelId: 'feedback' }, msg.id),
    /outside_project_scope/,
  );
  requirements.contextAccount = 'revoked';
  await assert.rejects(archive.assertReadable(selection), /context_denied/);
  assert.equal((await archive.read(ref, true)).contextError, true);
  await archive.assertReadable(chosen.selection);
  const old = await publish({ ...resource('test'), revision: 1, skillVersion: '2.0' });
  const updated = { ...ref, fingerprint: old.fingerprint };
  const archived = new TopicMaterials(root, 'other-watched-groups', archive).history(
    updated,
    undefined,
    archive.aliases(old),
  );
  assert.equal(archived.items.length, 1);
  const visible = archived.items[0].selected.requirement;
  await archive.historyContexts(updated, old, [visible]);
  assert.deepEqual(visible.messages, []);
  assert.equal(visible.assets.length, 2);
  await assert.rejects(archive.asset(chosen.selection, image.id), /context_denied/);
  const picture = await archive.asset(chosen.selection, chosen.selection.assets[0]);
  assert.ok('base64' in picture);
  await assert.rejects(archive.assertReadable(chosen.selection), /source_changed/);
  await assert.rejects(publish({ ...resource('test'), revision: 2, targetId: 'another-table' }), /source_changed/);
});

test('record history follows only live continuations, deduplicates pages and never widens the first selection', async (t) => {
  const { publish, archive } = await setup(t);
  const source = await publish(resource('table'));
  const row = await archive.read({ bindingId: source.id, fingerprint: source.fingerprint, recordId: 'one' }, true);
  const make = (id: string, createdAt: number) => ({
    ...account,
    id,
    channelId: 'feedback',
    anchorId: id,
    messages: [{ id, createdAt, version: '1', sender: '同事', text: '发言', assets: [] }],
  });
  const pages: (string | undefined)[] = [];
  const cursor = 'opaque:1&next=?%';
  const context = await requirementContexts(async (next) => {
    pages.push(next);
    return next === undefined
      ? { items: [make('later', 200)], hasMore: true, nextCursor: cursor }
      : { items: [make('later', 200), make('first', 100)], hasMore: false };
  }, source);
  assert.deepEqual(pages, [undefined, cursor]);
  assert.deepEqual(
    context.messages.map((m) => m.id),
    ['first', 'later'],
  );
  assert.equal(row.messages?.length, 1);
  const partial = await requirementContexts(
    async () => ({
      items: [
        make('kept', 300),
        { ...make('removed', 200), messages: [{ id: 'removed', version: '1', state: 'unavailable' }] },
      ],
    }),
    source,
  );
  assert.equal(partial.contextError, true);
  assert.deepEqual(
    partial.messages.map((m) => m.id),
    ['kept'],
  );
  await assert.rejects(
    requirementContexts(async () => ({ items: [make('later', 200)], hasMore: true, nextCursor: cursor }), source),
    /cursor_invalid/,
  );
});

test('direct record keeps the sender and document link, pins one verified table image, and never needs a group lookup', async (t) => {
  const { publish, archive, requirements, root, conn } = await setup(t);
  const oldHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = join(root, 'paseo');
  t.after(() => {
    if (oldHome) process.env.PASEO_HOME = oldHome;
    else delete process.env.PASEO_HOME;
  });
  const source = await publish(resource('personal'));
  requirements.directRecordId = 'two';
  const ref = { bindingId: source.id, fingerprint: source.fingerprint, recordId: 'two' };
  const row = await archive.read(ref, true);
  const msg = row.messages![0];
  assert.equal(msg.origin, 'direct');
  assert.equal(msg.sender, '小林');
  assert.match(msg.text, /https:\/\/alidocs.dingtalk.com\/i\/nodes\/example\?tableId=demo/);
  const image = row.assets.find((a) => a.resourceId === 'attachment')!;
  assert.match(image.sha256!, /^[a-f0-9]{64}$/);
  assert.equal(image.contextId, undefined);
  assert.deepEqual(msg.linkedAssetIds, [image.id]);
  assert.equal(row.assets.length, 2);
  const key = requirementKey(ref);
  const { selection } = changeRequirementPart({ [key]: selectedRequirement(row) }, row, 'message:' + msg.key)[key];
  assert.equal(selection.assets.length, 2);
  const bytes = requirements.originals.get('attachment')!;
  requirements.originals.set('attachment', requirements.originals.get('inline')!);
  await assert.rejects(archive.capture(selection), /artifact_integrity_failed/);
  requirements.originals.set('attachment', bytes);
  await archive.capture(selection);
  requirements.originals.delete('attachment');
  assert.deepEqual(archive.copies.original(row.materialId, image).bytes, bytes);
  const materials = new TopicMaterials(root, 'scope', archive);
  const preview = await materials.preview(new ArchiveTopics(conn), 'workspace', 'target', [], undefined, {
    requirementSelections: [selection],
  });
  assert.equal(preview.assets.filter((a) => a.sha256 === image.sha256).length, 1);
  assert.equal(materials.read(preview.id).references.length, 2);
  assert.ok(preview.text.includes(msg.text));
  assert.doesNotMatch(preview.text, /internal-direct-id|原话图片\.png/);
  requirements.contextAccount = 'revoked';
  await assert.rejects(archive.assertReadable(selection), /requirement_context_denied/);
  assert.equal(requirements.writes, 0);
});

test('legacy nameless table image opens before contexts, then keeps the strongest labels and only one original in preview', async (t) => {
  const { publish, archive, requirements, root, conn, state } = await setup(t);
  const oldHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = join(root, 'paseo');
  t.after(() => {
    if (oldHome) process.env.PASEO_HOME = oldHome;
    else delete process.env.PASEO_HOME;
  });
  await publish(resource('media'));
  requirements.directRecordId = 'two';
  const bytes = requirements.originals.get('attachment')!;
  const legacy = requirements.records[1];
  const userLink = 'https://example.invalid/docs/view?context=manual';
  const context =
    'https://example.invalid/communications/?context=' + 'a'.repeat(64) + '&library=default&resource=media';
  const raw = {
    resourceId: 'attachment',
    resourceUrl: 'https://private.invalid/untrusted',
    url: 'https://private.invalid/other',
  };
  Object.assign(legacy, { descriptionText: userLink, notes: userLink, context, inlineImages: [], attachments: [raw] });
  Object.assign(legacy.materials[0], {
    name: undefined,
    mimeType: '',
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  const row = (await archive.list({ query: '', status: '' })).items[1];
  const ref = requirementRef(row);
  assert.equal(row.assets[0].name, '附件');
  assert.equal(row.assets[0].mimeType, 'application/octet-stream');
  assert.equal(row.messages, undefined);
  assert.equal(state.requests.filter((r) => /\/(contexts|attachments)\b/.test(r.url)).length, 0);
  const original = await archive.asset(selectedRequirement(row).selection, row.assets[0].id);
  assert.ok('base64' in original && original.preview === 'image');
  assert.equal(original.mimeType, 'image/png');
  assert.deepEqual(Buffer.from(original.base64, 'base64'), bytes);
  const linked = await archive.withContexts(ref, row.materialId);
  assert.equal(linked.assets.length, 1);
  assert.equal(linked.assets[0].id, row.assets[0].id);
  assert.equal(linked.assets[0].name, '原话图片.png');
  assert.equal(linked.assets[0].mimeType, 'image/png');
  assert.equal(linked.assets[0].contextId, undefined);
  assert.deepEqual(linked.messages?.[0].linkedAssetIds, [row.assets[0].id]);
  const selection = { ...selectedRequirement(linked).selection, messages: [linked.messages![0].key] };
  assert.deepEqual(selection.assets, [row.assets[0].id]);
  const queue = new TopicMaterials(root, 'scope', archive);
  const preview = await queue.preview(new ArchiveTopics(conn), 'workspace', 'target', [], undefined, {
    requirementSelections: [selection],
  });
  assert.equal(preview.assets.length, 1);
  assert.equal(preview.assets[0].mimeType, 'image/png');
  assert.ok(preview.text.includes(userLink) && preview.text.includes('https://alidocs.dingtalk.com/'));
  assert.doesNotMatch(
    JSON.stringify([row, linked, preview, queue.read(preview.id)]),
    /private\.invalid|communications\/\?context=|cs-context:/,
  );
  assert.equal(state.requests.filter((r) => r.url.includes('/attachments/')).length, 1);
  assert.equal(state.requests.filter((r) => r.url.includes('/assets/')).length, 0);

  // Metadata only, no context/digest evidence. Match by resourceId, never by index.
  Object.assign(legacy.materials[0], { name: '附件', sha256: undefined });
  Object.assign(legacy, {
    attachments: [
      { resourceId: 'foreign', filename: 'wrong.pdf', type: 'application/pdf' },
      { ...raw, filename: '旧记录.png', type: 'image' },
    ],
  });
  const file = (await archive.read(ref)).assets[0];
  assert.equal(file.name, '旧记录.png');
  assert.equal(file.mimeType, 'image/png');
  assert.equal(file.sha256, undefined);
  assert.doesNotMatch(JSON.stringify(file), /private\.invalid/);
  assert.equal(requirements.writes, 0);
});

test('summary limits apply to UTF-8 bytes and to the number of records, independent of session material limits', () => {
  const record = { recordId: 'a', bindingId: 'b', fingerprint: 'f'.repeat(64) };
  const action = {
    action: 'requirements.previewNotice',
    channelId: 'g',
    records: Array.from({ length: 30 }, (_, i) => ({ ...record, recordId: 'r' + i })),
    text: '汉'.repeat(4000),
  };
  assert.equal(topicActionSchema.safeParse(action).success, true);
  assert.equal(topicActionSchema.safeParse({ ...action, records: [...action.records, record] }).success, false);
  assert.equal(topicActionSchema.safeParse({ ...action, text: action.text + 'a' }).success, false);
});

test('each approved channel has its own preview and confirmation even if a receipt is delayed', async (t) => {
  const { run, publish, project, requirements } = await setup(t);
  const table = resource('both');
  const source = await publish(table);
  const authorized = grants();
  authorized[1].operations.push('notify');
  requirements.bindings.at(-1)!.groupGrants = authorized;
  const records = [{ bindingId: source.id, fingerprint: source.fingerprint, recordId: 'one' }];
  const previews = await Promise.all(
    authorized.map(({ channelId }) => run<NoticePreview>({ action: 'requirements.previewNotice', records, channelId })),
  );
  assert.equal(project.notifications, 0);
  project.loseNext = true;
  const first = await run({ action: 'requirements.notify', requestId: randomUUID(), preview: previews[0] });
  const second = await run({ action: 'requirements.notify', requestId: randomUUID(), preview: previews[1] });
  assert.equal(first.state, 'uncertain');
  assert.equal(second.state, 'verified');
  assert.equal(second.channelId, 'shared');
  assert.equal((await run({ action: 'resources.receipt', requestId: first.requestId })).channelId, 'feedback');
  assert.equal(project.notifications, 2);
});

test('continuations only await the original job on its own connection, including late failures', async () => {
  const owner = {};
  let calls = 0;
  for (const fail of [true, false]) {
    let finish!: () => void;
    const work = async () => {
      calls++;
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      if (fail) throw Error('issue_version_conflict');
      return 'confirmed';
    };
    const token = (await waitForStatus(owner, work, 5)) as { statusWaitTicket: string };
    assert.ok(token.statusWaitTicket);
    await assert.rejects(waitForStatus({}, token.statusWaitTicket), /wait_expired/);
    assert.deepEqual(await waitForStatus(owner, token.statusWaitTicket, 5), token);
    finish();
    if (fail) await assert.rejects(waitForStatus(owner, token.statusWaitTicket), /issue_version_conflict/);
    else assert.equal(await waitForStatus(owner, token.statusWaitTicket), 'confirmed');
    await assert.rejects(waitForStatus(owner, token.statusWaitTicket), /wait_expired/);
  }
  assert.equal(calls, 2);
});

test('only documented preflight rejections release status actions, including native code 409 in HTTP 200', async (t) => {
  for (const [code, message, issue] of [
    [400, 'invalid_capability_status', false],
    [400, 'invalid_requirement_input', false],
    [400, 'invalid_issue_transition', true],
    [400, 'invalid_issue_required_fields', true],
    [403, 'issue_write_not_authorized', true],
    [403, 'capability_account_revoked', false],
    [409, 'capability_revision_conflict', false],
    [409, 'issue_version_conflict', true],
  ] as const) {
    assert.equal(rejectedStatusWrite(new ArchiveServiceError(code, message), issue), true);
    assert.equal(rejectedStatusWrite(new ArchiveServiceError(503, message), issue), false);
  }
  for (const reason of [
    'request_identity_conflict',
    'capability_operation_conflict',
    'capability_receipt_pending',
    'unknown',
  ])
    assert.equal(rejectedStatusWrite(new ArchiveServiceError(409, reason)), false);
  const { publish, archive, requirements, state } = await setup(t);
  await publish(resource('conflicts'));
  const { items } = await archive.list({ query: '', status: '' });
  const refs = items.map((item) => ({ ...requirementRef(item), expectedDigest: item.contentDigest }));
  const updates = new RequirementUpdates(archive);
  state.requests.length = 0;
  requirements.rejectNext = { code: 409, message: 'capability_revision_conflict' };
  const failed = await updates.update(refs, '进行中', randomUUID());
  assert.equal(failed.state, 'failed');
  assert.equal(failed.items[0].submissionState, 'not_submitted');
  assert.equal(failed.items[1].error, 'requirement_update_not_dispatched');
  assert.equal(updates.pending().length, 0);
  assert.equal(state.requests.filter((r) => r.method === 'PUT').length, 1);
  requirements.rejectNext = { code: 409, message: 'capability_receipt_pending' };
  const unknown = await updates.update(refs, '进行中', randomUUID());
  assert.equal(unknown.state, 'uncertain');
  await assert.rejects(updates.update(refs, '进行中', randomUUID()), /capability_receipt_pending/);
  const recovered = await updates.reconcile(unknown.requestId);
  assert.equal(recovered.state, 'uncertain');
  assert.equal(state.requests.filter((r) => r.method === 'PUT').length, 2);
  assert.equal(requirements.writes, 0);
});

test('status readback interruption keeps the exact receipt pending and later GET confirms without another PUT', async (t) => {
  const { publish, archive, requirements, state } = await setup(t);
  await publish(resource('readback'));
  const row = (await archive.list({ query: '', status: '' })).items[0];
  const ref = { ...requirementRef(row), expectedDigest: row.contentDigest };
  const updates = new RequirementUpdates(archive);
  const read = t.mock.method(archive, 'read', async () => {
    throw Error('service_unavailable');
  });
  const receipt = await updates.update([ref], '进行中', randomUUID());
  read.mock.restore();
  assert.equal(receipt.state, 'uncertain');
  assert.equal(receipt.items[0].error, 'requirement_status_readback_unavailable');
  const prior = requirements.operations.get(receipt.items[0].operationId)!;
  prior.recordId = 'not-the-target';
  const again = new RequirementUpdates(archive);
  assert.equal((await again.reconcile(receipt.requestId)).state, 'uncertain');
  prior.recordId = row.id;
  state.requests.length = 0;
  const recovered = await again.reconcile(receipt.requestId);
  assert.equal(recovered.items[0].observedStatus, '进行中');
  assert.equal(recovered.state, 'verified');
  assert.equal(requirements.writes, 1);
  assert.ok(state.requests.every((r) => r.method === 'GET'));
});

test('TAPD rejects stale versions, verifies actual platform status, blocks unknown writes and recovers only the original', async (t) => {
  const { run, state, project, root, conn } = await setup(t);
  const issueId = state.issues[0].id;
  const choices = () => run<Transition>({ action: 'issues.transitions', issueId });
  const input = {
    action: 'issues.transition' as const,
    issueId,
    requestId: randomUUID(),
    version: (await choices()).version,
    status: 'resolved',
    fields: { 处理说明: 'test' },
  };
  project.transitionFailure = { code: 409, message: 'issue_version_conflict' };
  const rejected = await run(input);
  assert.equal(rejected.state, 'failed');
  assert.equal(rejected.submissionState, 'not_submitted');
  assert.equal(project.transitions, 0);
  project.statusMismatch = true;
  const mismatch = await run({ ...input, requestId: randomUUID() });
  assert.equal(mismatch.state, 'uncertain');
  assert.equal(mismatch.error, 'issue_transition_readback');
  assert.equal(project.transitions, 1);
  const repeated = await run({
    ...input,
    requestId: randomUUID(),
    version: (await choices()).version,
    fields: { 处理说明: 'second' },
  });
  assert.equal(repeated.requestId, mismatch.requestId);
  project.statusMismatch = false;
  const restart = new ProjectResources(new ArchiveRequirements(conn, root, 'local'), () => {});
  const query = { action: 'resources.receipt' as const, requestId: mismatch.requestId };
  const original = project.operations.get(mismatch.requestId) as Record<string, unknown>;
  state.requests.length = 0;
  for (const [key, value] of [
    ['issueId', 'wrong'],
    ['status', 'new'],
    ['requestedStatus', 'new'],
    ['sourceId', 'wrong'],
  ]) {
    project.operations.set(mismatch.requestId, { ...original, [key]: value });
    assert.equal(((await restart.run(query)) as ResourceReceipt).state, 'uncertain');
  }
  project.operations.set(mismatch.requestId, original);
  const result = (await restart.run(query)) as ResourceReceipt;
  assert.equal(result.state, 'verified');
  assert.equal(result.status, 'resolved');
  assert.equal(project.transitions, 1);
  assert.ok(state.requests.every((r) => r.method === 'GET'));
});

test('requirement text and file checkboxes never silently re-add an unchecked inline image', async (t) => {
  const { publish, archive, state } = await setup(t);
  await publish(resource('manual'));
  const row = (await archive.list({ query: '', status: '' })).items[0];
  const key = requirementKey(requirementRef(row));
  const requests = state.requests.length;
  const text = changeRequirementPart({}, row, 'body');
  assert.deepEqual(text[key].selection.assets, []);
  const image = row.assets.find((a) => a.offset !== undefined)!;
  const file = row.assets.find((a) => a.offset === undefined)!;
  const both = changeRequirementPart(text, row, file.id);
  const onlyFile = changeRequirementPart(both, row, 'body');
  assert.deepEqual(onlyFile[key].selection.assets, [file.id]);
  assert.deepEqual(changeRequirementPart(onlyFile, row, 'body')[key].selection.assets, [file.id]);
  assert.ok(selectedRequirement(row).selection.assets.includes(image.id));
  assert.equal(state.requests.length, requests);
});

test('TAPD capability_receipt_pending remains uncertain across a restart and a changed request ID', async (t) => {
  const { project, run, root, conn, state } = await setup(t);
  const issueId = state.issues[0].id;
  const choices = await run<Transition>({ action: 'issues.transitions', issueId });
  const request = {
    action: 'issues.transition' as const,
    requestId: randomUUID(),
    issueId,
    version: choices.version,
    status: choices.items[0].id,
    fields: { 处理说明: '只提交一次' },
  };
  project.transitionFailure = { code: 503, message: 'capability_receipt_pending' };
  const receipt = await run(request);
  assert.equal(receipt.state, 'uncertain');
  assert.match(receipt.error!, /capability_receipt_pending/);
  assert.equal(receipt.submissionState, undefined);
  const restart = new ProjectResources(new ArchiveRequirements(conn, root, 'local'), () => {});
  const held = (await restart.run({ ...request, requestId: randomUUID() })) as ResourceReceipt;
  assert.equal(held.requestId, request.requestId);
  assert.equal(
    ((await restart.run({ action: 'resources.receipt', requestId: held.requestId })) as ResourceReceipt).state,
    'uncertain',
  );
  assert.equal(state.requests.filter((r) => r.method === 'POST' && r.url.endsWith('/transitions')).length, 1);
  assert.equal(project.transitions, 0);
});

test('notice card preview binds the displayed quote, recipients and message to the approved group', async (t) => {
  const { run, publish, requirements, project } = await setup(t);
  const source = await publish(resource('card'));
  requirements.bindings.at(-1)!.groupGrants = grants();
  const records = [{ bindingId: source.id, fingerprint: source.fingerprint, recordId: 'one' }];
  const resolve = { action: 'requirements.noticeOptions' as const, records, channelId: 'feedback' };
  await assert.rejects(run({ ...resolve, channelId: 'shared' }), /notification_denied/);
  const options = await run<{ version: string; defaults: string[] }>(resolve);
  assert.deepEqual(options.defaults, ['author', 'watch']);
  assert.equal(project.drafts.size, 0);
  const card = { version: options.version, quoteId: 'q1', mentionIds: ['extra'], link: true };
  const preview = await run<NoticePreview>({
    ...resolve,
    action: 'requirements.previewNotice',
    text: '请验证。',
    card,
  });
  assert.deepEqual(preview.card?.labels, ['提出甲', '关注乙', '测试丙']);
  const send = { action: 'requirements.notify' as const, preview, requestId: randomUUID() };
  await assert.rejects(
    run({ ...send, preview: { ...preview, card: { ...preview.card!, labels: [] } } }),
    /preview_changed/,
  );
  assert.equal(project.notifications, 0);
  assert.equal((await run(send)).state, 'verified');
  assert.equal(project.notifications, 1);
});
