import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ArchiveTopics } from '../server/archive-topics.ts';
import { CommunicationsConnection } from '../server/communications-connection.ts';
import { TopicMaterials } from '../server/topic-materials.ts';
import { startArchiveFixture } from './helpers/archive-service.ts';

test('topic association and merge identity survive the connector without granting manual confirmation', async () => {
  const fixture = await startArchiveFixture();
  const connection = new CommunicationsConnection({ endpoint: fixture.url, projectId: 'fixture-unused', watchedGroups: [{ sourceId: 'dingtalk:fixture', channelId: 'feedback' }] }, () => fixture.token);
  const archive = new ArchiveTopics(connection), root = mkdtempSync(join(tmpdir(), 'wb-topic-association-'));
  try {
    const original = fixture.state.topics[0];
    Object.assign(original, { associationState: 'provisional', provisionalReason: { code: 'association_below_threshold', detail: '关联评分不足' },
      pendingMerge: { targetTopicId: 'topic-2', waitReason: 'receipt' }, mergedHistory: [{ id: 'old-topic', title: '原话题' }] });
    const page = await archive.list({ query: '', limit: 30 }), detail = await archive.read(original.id);
    assert.equal(page.items[0].associationState, 'provisional');
    assert.deepEqual(detail.provisionalReason, original.provisionalReason);
    assert.deepEqual(detail.pendingMerge, original.pendingMerge);
    assert.deepEqual(JSON.parse(JSON.stringify(detail.mergedHistory)), original.mergedHistory);
    const materials = new TopicMaterials(root, 'association');
    const selected = { topicId: detail.id, revision: detail.revision, inputRevision: detail.inputRevision, messages: [{ id: detail.messages[0].id, version: detail.messages[0].version }], assets: [], includeAnalysis: false };
    const preview = await materials.preview(archive, 'workspace', 'agent', [selected]);
    assert.ok(preview.text.includes(detail.messages[0].text));
    Object.assign(original, { mergedIntoTopicId: 'topic-2', canonicalTopicId: 'topic-2', revision: original.revision + 1 });
    const alias = await archive.read(original.id);
    assert.equal(alias.canonicalTopicId, 'topic-2');
    const afterMerge = await materials.preview(archive, 'workspace', 'agent', [selected]);
    assert.equal(afterMerge.text, preview.text);
    assert.deepEqual(afterMerge.assets, preview.assets);
    assert.equal((await materials.preview(archive, 'workspace', 'agent', [{ ...selected, revision: original.revision }])).text, preview.text);
    const historicalAnalysis = await materials.preview(archive, 'workspace', 'agent', [{ ...selected, revision: original.revision, messages: [], includeAnalysis: true }]);
    assert.ok(historicalAnalysis.text.includes(alias.lastAnswer || alias.summary || ''));
    assert.equal(fixture.state.requests.filter(request => request.method !== 'GET').length, 0);
    assert.equal((await archive.read('topic-2')).associationState, 'confirmed');
  } finally { connection.close(); await fixture.close(); rmSync(root, { recursive: true, force: true }); }
});
