import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TopicMaterials } from '../server/topic-materials.ts';
import { ArchiveTopics } from '../server/archive-topics.ts';
import type { CommunicationsConnection } from '../server/communications-connection.ts';
import type { ArchiveMessage, ArchiveAsset } from '../shared/extensions/project-communications/topics.ts';

const group = { sourceId: 'source', channelId: 'channel', sourceAccountId: 'account' };
const message = (id: string, assets: ArchiveAsset[] = []): ArchiveMessage => ({
  ...group,
  id,
  assets,
  version: 'v1',
  sender: 'sender',
  createdAt: 1,
  text: 'frozen text',
});
const asset = (id: string): ArchiveAsset => ({ id, state: 'pending', kind: 'image', name: 'attachment' });
function fixture(first: ArchiveMessage[], load: (path: string) => unknown, head?: (path: string) => unknown) {
  const calls: string[] = [];
  const connection = {
    config: { libraryId: 'lib', watchedGroups: [group] },
    signal: new AbortController().signal,
    async archive(path: string) {
      const suffix = path.replace(/^libraries\/lib\//, '');
      calls.push(suffix);
      if (suffix === 'topics/t')
        return { id: 't', ...group, revision: 1, inputRevision: 1, messages: structuredClone(first) };
      return load(suffix);
    },
    async metadata(path: string) {
      calls.push('HEAD ' + path);
      return head?.(path);
    },
  };
  return { archive: new ArchiveTopics(connection as unknown as CommunicationsConnection), calls };
}

test('page and context authorization never enrich or freeze unrelated first-page attachments', async () => {
  const anchor = message('a', [asset('unselected')]);
  const next = message('next');
  const { archive, calls } = fixture([anchor], (path) => {
    if (path === 'topics/t/messages?offset=1' || path === 'messages/a/context')
      return { items: [next], hasMore: false };
    throw Error('unnecessary read');
  });
  assert.equal((await archive.messages('t', 1)).items[0].id, 'next');
  assert.equal((await archive.context('t', 'a')).items[0].id, 'next');
  assert.deepEqual(calls, ['topics/t', 'topics/t/messages?offset=1', 'topics/t', 'messages/a/context']);
  anchor.sourceAccountId = 'different';
  await assert.rejects(archive.messages('t', 1), /outside_scope/);
  assert.equal(calls.at(-1), 'topics/t');
});

test('a reply uses one exact original for both rendered content and attachment ownership', async () => {
  const m = { ...message('reply', [asset('photo')]), replyTo: 'quoted', externalMessageId: 'reply-native' };
  const { archive, calls } = fixture([m], (path) => {
    if (path === 'messages/reply')
      return {
        ...m,
        nativeConversationId: 'group',
        replyPreview: { state: 'missing' },
        attachments: [{ id: 'photo', resourceMessageId: 'quoted', resourceConversationId: 'group' }],
      };
    throw Error('unexpected read');
  });
  assert.equal((await archive.read('t')).messages[0].assets[0].role, 'quote');
  assert.deepEqual(calls, ['topics/t', 'messages/reply']);
});

test('metadata sharing does not copy another message role or resource identity and limits simultaneous reads', async () => {
  const assets = Array.from({ length: 10 }, (_, n) => asset(String(n)));
  const second = { ...asset('0'), role: 'message' as const, resourceId: 'second' };
  assets[0].resourceId = 'first';
  const input = [message('first', assets), message('second', [second])];
  let active = 0,
    peak = 0;
  const { archive, calls } = fixture(input, async (path) => {
    active++;
    peak = Math.max(active, peak);
    await new Promise<void>((r) => setImmediate(r));
    active--;
    return { id: path.split('/')[1], state: 'ready', mimeType: 'image/png', size: 42 };
  });
  const detail = await archive.read('t');
  assert.equal(peak, 4);
  assert.equal(calls.filter((path) => path.endsWith('/info')).length, 10);
  assert.deepEqual(
    detail.messages.map((m) => m.assets[0].resourceId),
    ['first', 'second'],
  );
  assert.equal(detail.messages[1].assets[0].role, 'message');
  assert.equal(detail.messages[0].assets[0].role, undefined);
  assert.deepEqual(
    detail.messages[0].assets.map((a) => a.id),
    assets.map((a) => a.id),
  );
  assert.ok(assets.every((a) => a.state === 'pending'));
});

test('a temporary HEAD or context failure cannot poison the next verified read', async () => {
  let heads = 0,
    contexts = 0;
  const m = message('video', [{ ...asset('v'), kind: 'video', mimeType: 'video/mp4' }]);
  const { archive } = fixture(
    [m],
    (path) => {
      if (path === 'messages/video/context') {
        if (++contexts === 1) throw Error('timeout');
        return { items: [message('other')] };
      }
      throw Error('metadata not ready');
    },
    () => {
      if (++heads === 1) throw Error('timeout');
      return { mimeType: 'video/mp4', size: 50 };
    },
  );
  assert.equal((await archive.read('t')).messages[0].assets[0].state, 'pending');
  assert.equal((await archive.read('t')).messages[0].assets[0].state, 'ready');
  assert.equal(heads, 2);
  await assert.rejects(archive.context('t', 'video'), /timeout/);
  assert.equal((await archive.context('t', 'video')).items[0].id, 'other');
});

test('the membership index is insufficient if the returned original names another message', async () => {
  const { archive, calls } = fixture([], (path) => {
    if (path.startsWith('topics?')) return { items: [{ id: 't' }] };
    if (path === 'messages/expected') return message('different', [asset('foreign')]);
    return {};
  });
  await assert.rejects(archive.member(await archive.read('t'), 'expected'), /topic_material_reference_invalid/);
  assert.equal(
    calls.some((path) => path.includes('assets/')),
    false,
  );
});

test('reading a selected legacy attachment leaves unrelated previews untouched', async () => {
  const m = message('selected', [asset('unavailable')]);
  const { archive, calls } = fixture([message('unrelated', [asset('other')]), m], () => {
    throw Error('not ready');
  });
  await assert.rejects(archive.asset('t', m.id, 'unavailable'), /asset_not_ready/);
  assert.deepEqual(calls, ['topics/t', 'assets/unavailable/info']);
});

test('group and older member reads reuse the original that already proved their identity', async () => {
  const reply = {
    ...message('r', [asset('a')]),
    replyTo: 'quoted',
    externalMessageId: 'reply-native',
    attachments: [{ id: 'a', resourceMessageId: 'quoted' }],
  };
  const { archive, calls } = fixture([], (path) => {
    if (path.startsWith('topics?')) return { items: [{ id: 't' }] };
    if (path === 'messages/r') return reply;
    throw Error('unexpected request');
  });
  assert.equal((await archive.groupMessage(group, 'r')).assets[0].role, 'quote');
  assert.deepEqual(calls, ['messages/r']);
  assert.equal((await archive.member(await archive.read('t'), 'r')).assets[0].role, 'quote');
  assert.equal(calls.filter((p) => p === 'messages/r').length, 2);
});

test('legacy previews read only relevant originals and never add an unrelated first-page message', async (ctx) => {
  const root = mkdtempSync(join(tmpdir(), 'wb-selected-'));
  ctx.after(() => rmSync(root, { recursive: true, force: true }));
  const unused = { ...message('unselected', [asset('not-selected')]), text: 'not chosen' };
  const { archive, calls } = fixture([message('chosen'), unused], () => {
    throw Error('unexpected read');
  });
  const preview = await new TopicMaterials(root, 'test').preview(archive, 'workspace', 'agent', [
    {
      topicId: 't',
      revision: 1,
      inputRevision: 1,
      messages: [{ id: 'chosen', version: 'legacy' }],
      assets: [],
      includeAnalysis: false,
    },
  ]);
  assert.equal(preview.text, 'frozen text');
  assert.equal(preview.assets.length, 0);
  assert.deepEqual(calls, ['topics/t']);
});

test('an association page stuck on its own cursor stops without accepting an unrelated original', async () => {
  const { archive, calls } = fixture([], () => ({
    items: [],
    hasMore: true,
    next: { beforeUpdated: 5, beforeId: 'same' },
  }));
  await assert.rejects(archive.context('t', 'unknown'), /not_associated/);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((path) => path.startsWith('topics')));
});

test('a repeated attachment ID with conflicting original content cannot reuse the first preview bytes', async (ctx) => {
  const root = mkdtempSync(join(tmpdir(), 'wb-asset-binding-'));
  const previous = process.env.WORKSPACE_WORKBENCH_ARTIFACT_ROOT;
  process.env.WORKSPACE_WORKBENCH_ARTIFACT_ROOT = join(root, 'artifacts');
  ctx.after(() => {
    if (previous == null) delete process.env.WORKSPACE_WORKBENCH_ARTIFACT_ROOT;
    else process.env.WORKSPACE_WORKBENCH_ARTIFACT_ROOT = previous;
    rmSync(root, { recursive: true, force: true });
  });
  const bytes = Buffer.from('original');
  const members = ['first', 'second'].map((id, index) =>
    message(id, [
      {
        id: 'shared',
        state: 'ready',
        name: 'example.txt',
        mimeType: 'text/plain',
        sha256: index ? '0'.repeat(64) : createHash('sha256').update(bytes).digest('hex'),
      },
    ]),
  );
  const { archive } = fixture(members, () => {
    throw Error('unexpected request');
  });
  const read = ctx.mock.method(archive, 'materialOriginal', async () => ({ bytes, mimeType: 'text/plain' }));
  await assert.rejects(
    new TopicMaterials(root, 'test').preview(archive, 'workspace', 'agent', [
      {
        topicId: 't',
        revision: 1,
        inputRevision: 1,
        messages: [],
        includeAnalysis: false,
        assets: members.map((m) => ({ id: 'shared', messageId: m.id, messageVersion: m.version })),
      },
    ]),
    /topic_asset_version_changed/,
  );
  assert.equal(read.mock.callCount(), 1);
});
