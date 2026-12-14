import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ArchiveRequirements } from '../server/archive-requirements.ts';
import { CommunicationsConnection } from '../server/communications-connection.ts';
import { RequirementUpdates } from '../server/requirement-updates.ts';
import { ArchiveTopics } from '../server/archive-topics.ts';
import { TopicMaterials } from '../server/topic-materials.ts';
import {
  requirementKey,
  requirementRef,
  requirementAttention,
  requirementMaterialText,
} from '../shared/extensions/project-communications/requirements.ts';
import { topicActionSchema } from '../shared/extensions/project-communications/topics.ts';
import { selectedRequirement, changeRequirementPart } from '../client/requirement-selection.ts';
import { materialCounts } from '../client/topic-selection.ts';
import { startArchiveFixture } from './helpers/archive-service.ts';
async function setup() {
  const fixture = await startArchiveFixture(),
    root = mkdtempSync(join(tmpdir(), 'wb-requirements-'));
  const connection = new CommunicationsConnection(
    { endpoint: fixture.url, projectId: 'fixture', libraryId: 'default' },
    () => fixture.token,
  );
  const archive = new ArchiveRequirements(connection, root, 'scope');
  return {
    ...fixture,
    root,
    connection,
    archive,
    close: async () => {
      connection.close();
      await fixture.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
async function bind(archive: ArchiveRequirements) {
  const info = await archive.sources();
  await archive.bind(info.items[0], info.revision);
  const page = await archive.list({ query: '', status: '' });
  return Promise.all(page.items.map((item) => archive.read(requirementRef(item))));
}

test('requirements discover explicit project bindings, isolate libraries/accounts and retain empty filtered pages', async () => {
  const s = await setup();
  try {
    const info = await s.archive.sources();
    assert.equal(info.state, 'unconfigured');
    assert.equal(info.items.length, 1);
    assert.ok(!JSON.stringify(info).includes('credentialRef'));
    const records = await bind(s.archive);
    assert.equal(records[0].title, '');
    assert.equal(records[0].effectiveStatus, '待处理');
    assert.equal(records[0].priority, '高');
    const filtered = await s.archive.list({ query: '', status: '已上线' });
    assert.equal(filtered.items.length, 0);
    assert.equal(filtered.next, '2');
    const next = await s.archive.list({ query: '', status: '已上线', cursor: filtered.next });
    assert.equal(next.items[0].id, 'three');
    assert.equal(next.next, undefined);
    assert.equal((await s.archive.list({ query: '第二段', status: '' })).items.length, 2);
    s.requirements.deny = true;
    await assert.rejects(s.archive.read(requirementRef(records[0])), /capability_account_revoked/);
    s.requirements.deny = false;
    s.requirements.bindings[0].sourceAccountId = 'account-b';
    assert.equal((await s.archive.sources()).state, 'unconfigured');
    await assert.rejects(s.archive.read(requirementRef(records[0])), /requirement_source_changed/);
    s.requirements.unavailable = true;
    assert.equal((await s.archive.sources()).state, 'unavailable');
  } finally {
    await s.close();
  }
});

test('requirement selected text and both originals survive refresh and restart; preview/send/receipt keep source and target without marking complete', async () => {
  const s = await setup();
  const oldHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = join(s.root, 'paseo');
  try {
    const [record] = await bind(s.archive),
      selected = selectedRequirement(record),
      ref = requirementRef(record);
    const key = requirementKey(ref),
      basket = { [key]: selected };
    await s.archive.capture(selected.selection);
    assert.equal(materialCounts({}, {}, basket).requirements, 1);
    assert.equal(materialCounts({}, {}, basket).assets, 2);
    s.requirements.records[0].descriptionText = '后来新增文字，不得替换';
    s.requirements.records[0].inlineImages = [];
    s.requirements.originals.clear();
    const current = (await s.archive.list({ query: '', status: '' })).items[0];
    assert.notEqual(current.materialId, record.materialId);
    assert.equal(changeRequirementPart(basket, current, 'body'), basket);
    const restarted = new ArchiveRequirements(s.connection, s.root, 'scope');
    assert.equal(restarted.saved(selected.selection).description, record.description);
    const materials = new TopicMaterials(s.root, 'scope'),
      archive = new ArchiveTopics(s.connection);
    const preview = await materials.preview(archive, 'workspace', 'agent', [], undefined, {
      requirementSelections: [selected.selection],
    });
    assert.ok(preview.text.includes(record.description));
    assert.ok(!preview.text.includes(s.requirements.records[0].descriptionText));
    assert.equal(preview.assets.length, 2);
    assert.equal(preview.requirements![0].ref.recordId, 'one');
    assert.equal(preview.workspaceId, 'workspace');
    const writes = s.requirements.writes;
    let sent = 0;
    const result = await materials.send(
      preview.id,
      'agent',
      async (value) => {
        sent++;
        assert.equal(value.text, preview.text);
        throw Error('lost receipt');
      },
      undefined,
      async (refs) => {
        for (const ref of refs) await restarted.assertReadable(ref);
      },
    );
    assert.equal(result.state, 'uncertain');
    await materials.send(preview.id, 'agent', async () => {
      sent++;
      return { delivery: 'accepted' };
    });
    assert.equal(sent, 1);
    const accepted = await materials.receipt(preview.id, 'agent', async () => ({ delivery: 'accepted', messageId: 'message' }));
    assert.equal(accepted.state, 'accepted');
    assert.equal(s.requirements.writes, writes);
    assert.equal(s.requirements.records[0].status, '');
    const history = materials.history(ref);
    assert.equal(history.items.length, 1);
    assert.equal(history.items[0].selected.requirement.description, record.description);
    assert.equal(history.items[0].preview.messageId, 'message');
    assert.throws(() => new ArchiveRequirements(s.connection, s.root, 'another-scope').saved(selected.selection), /ENOENT/);
  } finally {
    if (oldHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = oldHome;
    await s.close();
  }
});

test('requirement status writes are journaled, read back and unknown results reconcile with the same receipt without replay', async () => {
  const s = await setup();
  try {
    const records = await bind(s.archive),
      updates = new RequirementUpdates(s.archive);
    const refs = records.map(requirementRef),
      id = randomUUID();
    s.requirements.lostWriteReply = true;
    const unknown = await updates.update(refs, '进行中', id);
    assert.equal(unknown.state, 'uncertain');
    assert.equal(s.requirements.writes, 1);
    assert.equal(unknown.items[1].error, 'requirement_update_not_dispatched');
    await updates.update(refs, '进行中', id);
    assert.equal(s.requirements.writes, 1);
    await assert.rejects(updates.update(refs, '待测试', randomUUID()), /capability_receipt_pending/);
    const restarted = new RequirementUpdates(new ArchiveRequirements(s.connection, s.root, 'scope'));
    assert.equal(restarted.pending().length, 1);
    const resolved = await restarted.reconcile(id);
    assert.equal(resolved.items[0].state, 'verified');
    assert.equal(resolved.items[0].observedStatus, '进行中');
    assert.equal(s.requirements.writes, 1);
    assert.equal(restarted.pending().length, 0);
    await assert.rejects(updates.update(refs, '待测试', id), /request_identity_conflict/);
    const success = await updates.update(refs, '待测试', randomUUID());
    assert.equal(success.state, 'verified');
    assert.ok(success.items.every((item) => item.observedStatus === '待测试'));
    await assert.rejects(updates.update(refs, 'invented', randomUUID()), /invalid_capability_status/);
    s.requirements.deny = true;
    await assert.rejects(updates.update(refs, '待上线', randomUUID()), /capability_account_revoked/);
  } finally {
    await s.close();
  }
});

test('requirement selection limits, source mismatch and processing attention stay explicit', async () => {
  const s = await setup();
  try {
    const [record] = await bind(s.archive),
      selected = selectedRequirement(record);
    assert.equal(
      topicActionSchema.safeParse({ action: 'preview', selections: [], requirementSelections: [selected.selection] }).success,
      true,
    );
    assert.equal(
      topicActionSchema.safeParse({
        action: 'preview',
        selections: [],
        requirementSelections: Array(21).fill(selected.selection),
      }).success,
      false,
    );
    const imagesOnly={...selected,selection:{...selected.selection,body:false}};
    assert.equal(requirementMaterialText(imagesOnly).includes(record.description.split('\n')[0]),false);
    assert.equal(requirementAttention('进行中'), 'active');
    assert.equal(requirementAttention('已上线'), 'done');
    assert.equal(requirementAttention('待处理'), 'normal');
    assert.throws(() => s.archive.saved({ ...selected.selection, body: false, assets: [] }), /topic_material_empty/);
    assert.throws(() => s.archive.saved({ ...selected.selection, recordId: 'other' }), /requirement_copy_invalid/);
    assert.throws(
      () => s.archive.saved({ ...selected.selection, assets: [selected.selection.assets[0], selected.selection.assets[0]] }),
      /requirement_copy_invalid/,
    );
    const metadata = JSON.stringify(selected);
    await s.archive.list({ query: '', status: '' });
    assert.equal(JSON.stringify(selected), metadata);
  } finally {
    await s.close();
  }
});

test('requirements reject changed bindings at dispatch, retain original receipts and keep repeated inline occurrences selectable', async () => {
  const s = await setup();
  const oldHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = join(s.root, 'paseo');
  try {
    s.requirements.records[0].inlineImages.push({ ...s.requirements.records[0].inlineImages[0], offset: 12 });
    const [record] = await bind(s.archive),
      selected = selectedRequirement(record);
    assert.equal(record.assets.length, 3);
    assert.equal(new Set(record.assets.map((asset) => asset.id)).size, 3);
    await s.archive.capture(selected.selection);
    const materials = new TopicMaterials(s.root, 'scope'),
      preview = await materials.preview(new ArchiveTopics(s.connection), 'workspace', 'agent', [], undefined, {
        requirementSelections: [selected.selection],
      });
    s.requirements.bindings[0].revision++;
    let sent = 0;
    await assert.rejects(
      materials.send(
        preview.id,
        'agent',
        async () => {
          sent++;
          return { delivery: 'accepted' };
        },
        undefined,
        async (refs) => {
          for (const ref of refs) await s.archive.assertReadable(ref);
        },
      ),
      /requirement_source_changed/,
    );
    assert.equal(sent, 0);
    assert.equal(materials.read(preview.id).state, 'preview');
  } finally {
    if (oldHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = oldHome;
    await s.close();
  }
});

test('a verified original status receipt remains recoverable after source configuration changes', async () => {
  const s = await setup();
  try {
    const records = await bind(s.archive),
      updates = new RequirementUpdates(s.archive),
      id = randomUUID();
    s.requirements.lostWriteReply = true;
    const result = await updates.update([requirementRef(records[0])], '进行中', id);
    s.requirements.operations.get(result.items[0].operationId)!.state = 'verified';
    s.requirements.bindings[0].revision++;
    const receipt = await updates.reconcile(id);
    assert.equal(receipt.items[0].state, 'failed');
    assert.equal(receipt.items[0].error, 'requirement_status_readback_unavailable');
    assert.equal(s.requirements.writes, 1);
    assert.equal(updates.pending().length, 0);
    const info = await s.archive.sources();
    await s.archive.bind(info.items[0], info.revision);
  } finally {
    await s.close();
  }
});

test('pending status only blocks affected rows across restart and keeps the original operation', async () => {
  const s = await setup();
  try {
    const refs = (await bind(s.archive)).map(requirementRef);
    const updates = new RequirementUpdates(s.archive);
    s.requirements.lostWriteReply = true;
    const lost = await updates.update(refs, '进行中', randomUUID());
    const restarted = new RequirementUpdates(new ArchiveRequirements(s.connection, s.root, 'scope'));
    await assert.rejects(restarted.update([refs[0]], '待测试', randomUUID()), /capability_receipt_pending/);
    assert.equal((await restarted.update([refs[1]], '待测试', randomUUID())).state, 'verified');
    assert.equal((await restarted.reconcile(lost.requestId)).items[0].state, 'verified');
    assert.equal(s.requirements.writes, 2);
  } finally {
    await s.close();
  }
});

test('reload exposes only a recent read-only summary of the current unfiltered first page', async () => {
  const s = await setup();
  try {
    await bind(s.archive);
    await s.archive.list({ query: 'unmatched', status: '' });
    const reload = new ArchiveRequirements(s.connection, s.root, 'scope');
    const recent = (await reload.sourceOptions()).recent!;
    assert.equal(recent.items.length, 2);
    assert.deepEqual(Object.keys(recent.items[0]).sort(), ['status', 'title']);
    assert.equal(recent.items[0].status, '待处理');
    assert.equal((await new ArchiveRequirements(s.connection, s.root, 'other').sourceOptions()).recent, undefined);
    assert.equal((await reload.sources()).recent, undefined);
    const binding = s.requirements.bindings[0];
    binding.enabled = false;
    assert.equal((await reload.sourceOptions()).recent, undefined);
    binding.enabled = true;
    const file = join(s.root, 'extensions', 'requirements-recent.json');
    const snapshot = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...snapshot, at: Date.now() - 16 * 60_000 }));
    assert.equal((await reload.sourceOptions()).recent, undefined);
    writeFileSync(file, '{');
    assert.equal((await reload.sourceOptions()).recent, undefined);
  } finally { await s.close(); }
});

test('rich notes are preserved across list, detail and selection without serializing unrecognized cells', async () => {
  const s = await setup();
  try {
    const notes = '第一项\n\n第二项\nhttps://alidocs.dingtalk.com/i/nodes/example';
    const row = s.requirements.records[0];
    Object.assign(row, { notes: { markdown: notes } });
    const [record] = await bind(s.archive);
    assert.equal(record.notes, notes);
    assert.equal(record.notesReadOnly, undefined);
    const page = await s.archive.list({ query: '', status: '' });
    assert.equal(page.items[0].notes, notes);
    assert.ok(requirementMaterialText(selectedRequirement(record)).includes(notes));
    Object.assign(row, { notes: { unknown: 'future' } });
    const unsupported = await s.archive.read(requirementRef(record));
    assert.equal(unsupported.notes, undefined);
    assert.equal(unsupported.notesReadOnly, true);
    Object.assign(row, { notes: '明文补充' });
    assert.equal((await s.archive.read(requirementRef(record))).notes, '明文补充');
    assert.equal(record.notes, notes);
  } finally { await s.close(); }
});

test('archive views share record IDs, preserve pagination and keep active snapshots separate', async () => {
  const s = await setup();
  try {
    await bind(s.archive);
    const row = s.requirements.records[2];
    const now = Date.now();
    Object.assign(row, { releasedAt: now - 4 * 86400000, archivedAt: now - 86400000 });
    const page = (view: '当前需求' | '已归档' | '最近上线' | '全部需求') =>
      s.archive.list({ query: '', status: '', cursor: '2', view });
    assert.deepEqual((await page('当前需求')).items, []);
    for (const view of ['已归档', '最近上线', '全部需求'] as const) {
      const { items } = await page(view);
      assert.equal(items[0].id, row.id);
      assert.equal(items[0].archivedAt, now - 86400000);
    }
    Object.assign(row, { releasedAt: now - 31 * 86400000 });
    assert.equal((await page('最近上线')).items.length, 0);
    Object.assign(row, { effectiveStatus: '待处理', status: '待处理' });
    assert.equal((await page('已归档')).items.length, 0);
    assert.equal((await page('当前需求')).items[0].id, row.id);
    await s.archive.list({ query: '', status: '', view: '已归档' });
    assert.equal((await s.archive.sourceOptions()).recent?.items.length, 2);
  } finally {
    await s.close();
  }
});
