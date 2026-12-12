import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requirementAssets, type RequirementContexts } from '../server/requirement-assets.ts';
import type { ContextAsset } from '../server/requirement-contexts.ts';
import type { RequirementAsset } from '../shared/extensions/project-communications/requirements.ts';

const table: RequirementAsset = {
  id: 'a'.repeat(64),
  fieldId: 'attachments',
  resourceId: 'table-file',
  name: '同名.png',
  mimeType: 'image/png',
  size: 400,
  state: 'ready',
};
const digest = 'f'.repeat(64);
function context(...assets: Partial<ContextAsset>[]): RequirementContexts {
  const messages = assets.map((_, i) => ({
    key: String(i).repeat(64),
    id: 'm' + i,
    version: 'v',
    sourceId: 'dingtalk',
    sourceAccountId: 'a',
    channelId: 'c',
    anchorId: 'm0',
    contextId: 'x',
    sender: '同事',
    text: '讨论',
    createdAt: i,
  }));
  return {
    messages,
    assets: assets.map((asset, i) => ({
      ...table,
      id: String(i + 1).repeat(64),
      resourceId: 'archive-' + i,
      fieldId: 'context',
      messageKey: messages[i].key,
      contextId: 'x',
      ...asset,
    })),
  };
}

test('one image linked by id and digest is selectable once, preserving every original message', () => {
  const data = context({ sha256: digest }, { tableResourceId: table.resourceId, sha256: digest });
  const result = requirementAssets([table, { ...table, resourceId: 'copy', id: 'c'.repeat(64), sha256: digest }], data);
  assert.deepEqual(result.assets, [{ ...table, sha256: digest }]);
  assert.deepEqual(
    result.messages?.map((m) => m.linkedAssetIds),
    [[table.id], [table.id]],
  );
  assert.equal(table.sha256, undefined);
  assert.equal(requirementAssets([table], context({ tableResourceId: table.resourceId })).assets.length, 1);
  const extensionless = { ...table, name: '图片', mimeType: 'application/octet-stream', sha256: digest };
  assert.equal(requirementAssets([extensionless], data).assets[0].mimeType, 'image/png');
});

test('legacy names, archive ids and mismatched digests are never used to merge unrelated originals', () => {
  const originals = context(
    { resourceId: table.resourceId },
    {},
    { sha256: 'e'.repeat(64), tableResourceId: table.resourceId },
  );
  const result = requirementAssets([{ ...table, sha256: digest }], originals);
  assert.equal(result.assets.length, 4);
  assert.ok(result.messages?.every((m) => !m.linkedAssetIds));
  assert.equal(result.assets[1].contextId, 'x');
});

test('a missing or unavailable table attachment still opens through its pinned context route', () => {
  const original = context({ tableResourceId: table.resourceId, sha256: digest }, { sha256: digest });
  for (const rows of [[], [{ ...table, state: 'unavailable' }]]) {
    const result = requirementAssets(rows, original);
    assert.equal(result.assets.length, 1);
    assert.equal(result.assets[0].resourceId, 'archive-0');
    assert.equal(result.assets[0].contextId, 'x');
    assert.deepEqual(result.messages?.[1].linkedAssetIds, [result.assets[0].id]);
  }
});
