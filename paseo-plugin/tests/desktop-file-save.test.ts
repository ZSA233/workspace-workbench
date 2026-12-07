import test from 'node:test';
import assert from 'node:assert/strict';
import { saveNativeFile } from '../client/save-native-file.ts';
import { saveChatMediaFile } from '../client/save-chat-media.ts';
import { checksum, encode, pickSaveDestination } from '../client/files-platform.ts';
import { DESKTOP_SAVE_BYTES } from '../client/desktop-file-save.ts';
import { FileTransferStore } from '../client/files-store.ts';
import type { FileTask } from '../shared/files.ts';

const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Paseo/0.19.2 Chrome/152 Electron/44.2.0';
const bytes = Buffer.alloc(33784, 37), revision = 'a'.repeat(64);
const target = { workspaceId: 'native', serverId: 'host', path: 'report.md', revision: 1 };
const metadata = (size = bytes.length) => ({ name: 'report.md', serverId: 'host', size, revision, url: '/api/files/download?token=fixture' });
const chunk = { offset: 0, size: bytes.length, revision, base64: bytes.toString('base64'), sha256: checksum(bytes) };

function desktop() {
  const blobs: Blob[] = [], downloads: string[] = [], timers: Array<() => void> = [];
  let pickerCalls = 0;
  class BrowserURL extends URL {
    static createObjectURL(blob: Blob) { blobs.push(blob); return 'blob:desktop'; }
    static revokeObjectURL() {}
  }
  const values: Record<string, unknown> = {
    navigator: { userAgent: ua, storage: {} }, WorkbenchFileSave: undefined, URL: BrowserURL,
    showSaveFilePicker: async () => { pickerCalls++; throw new DOMException('File system permission denied', 'NotAllowedError'); },
    document: { body: { appendChild() {} }, createElement: () => ({ href: '', download: '', click() { downloads.push(this.download); }, remove() {} }) },
    setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; },
  };
  const original = new Map(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  return { blobs, downloads, pickerCalls: () => pickerCalls,
    restore: () => { for (const [key, value] of original) { if (value) Object.defineProperty(globalThis, key, value); else delete (globalThis as any)[key]; } },
  };
}

test('Paseo Desktop native export delegates all verified bytes without using the denied picker', async () => {
  const env = desktop();
  try {
    const result = await saveNativeFile(target, async input => input.action === 'download' ? metadata() : chunk, () => {});
    assert.equal(result, 'delegated'); assert.equal(env.pickerCalls(), 0);
    assert.deepEqual(env.downloads, ['report.md']);
    assert.deepEqual(Buffer.from(await env.blobs[0].arrayBuffer()), bytes);
  } finally { env.restore(); }
});

test('metadata failures, corrupt content and oversized exports create no empty desktop download', async () => {
  const env = desktop();
  try {
    await assert.rejects(saveNativeFile(target, async () => { throw Error('Transport closed'); }, () => {}), /Transport closed/);
    await assert.rejects(saveNativeFile(target, async input => input.action === 'download' ? metadata() : { ...chunk, sha256: 'b'.repeat(64) }, () => {}), /校验失败/);
    let reads = 0;
    await assert.rejects(saveNativeFile(target, async input => { if (input.action !== 'download') reads++; return metadata(DESKTOP_SAVE_BYTES + 1); }, () => {}), /64 MiB/);
    assert.equal(reads, 0); assert.deepEqual(env.downloads, []); assert.deepEqual(env.blobs, []); assert.equal(env.pickerCalls(), 0);
  } finally { env.restore(); }
});

test('a genuinely empty source can be delegated and a legacy native owner keeps its priority', async () => {
  const env = desktop();
  try {
    assert.equal(await saveNativeFile(target, async () => metadata(0), () => {}), 'delegated');
    assert.equal(env.blobs[0].size, 0);
    let opened = 0;
    (globalThis as any).WorkbenchFileSave = { open: async () => { opened++; return { write: async () => {}, close: async () => {}, abort: async () => {} }; } };
    const destination = await pickSaveDestination('native.md');
    assert.equal(destination.completion, undefined); assert.equal(opened, 1); await destination.discard();
  } finally { env.restore(); }
});

test('chat attachments use the same desktop adapter and preserve exact original bytes', async () => {
  const env = desktop();
  try {
    const file = { assetId: 'f'.repeat(64), name: 'report.md', mimeType: 'text/markdown', size: bytes.length, available: true };
    await saveChatMediaFile(file, async () => metadata(), async () => chunk);
    assert.equal(env.pickerCalls(), 0); assert.deepEqual(env.downloads, ['report.md']);
    assert.deepEqual(Buffer.from(await env.blobs[0].arrayBuffer()), bytes);
  } finally { env.restore(); }
});

test('transfer receipts record desktop handoff as delegated rather than locally complete', async () => {
  const env = desktop(), controls: string[] = [];
  let task: FileTask | undefined;
  const store = new FileTransferStore('desktop-delegated-save');
  const stop = store.bind(async input => {
    if (input.action === 'tasks') return { tasks: task ? [structuredClone(task)] : [], temporaryBytes: 0 };
    if (input.action === 'download') { task = { id: input.id, workspaceId: 'main', instance: 'one', workspaceName: 'main', path: '', direction: 'download', name: 'report.md', state: 'active', size: bytes.length, offset: 0, createdAt: 1, updatedAt: 1 }; return structuredClone(task); }
    if (input.action === 'read') return { offset: 0, size: bytes.length, data: encode(bytes), sha256: checksum(bytes) };
    if (input.action === 'ack') { task!.offset = input.offset; task!.updatedAt++; return structuredClone(task); }
    if (input.action === 'control') { controls.push(input.command); task!.state = input.command; task!.updatedAt++; return structuredClone(task); }
    throw Error('Unexpected action ' + input.action);
  });
  try {
    await store.poll(); await store.download('main', 'one', ['report.md'], 'report.md'); await store.poll();
    for (let i = 0; i < 100 && task?.state !== 'delegated'; i++) await Promise.resolve();
    assert.deepEqual(controls, ['delegated']); assert.equal(env.pickerCalls(), 0);
    assert.deepEqual(env.downloads, ['report.md']);
    assert.deepEqual(Buffer.from(await env.blobs[0].arrayBuffer()), bytes);
    assert.equal(store.getSnapshot().tasks[0].destinationSelected, false);
  } finally { stop(); env.restore(); }
});
