import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeFileSelections } from '../client/native-file-state.ts';
import { readNativeFileContext, nativeFileModuleIds, nativeFileEntryUrl, type NativeFileModules } from '../client/native-file-context.ts';
import { nativeFileRelativePath } from '../client/native-file-location.ts';
import { handleNativeFile,readNativeOutboundFile } from '../server/native-file.ts';
import { nativeFileRequest } from '../shared/native-file.ts';
import type { HostConnection } from '../server/host-connection.ts';
import { FilesTreeState } from '../client/files-tree-store.ts';
import { saveNativeFile } from '../client/save-native-file.ts';
import { checksum } from '../client/files-platform.ts';

test('native file selection is per host/conversation and manual selection survives unrelated state updates', () => {
  const store = new NativeFileSelections();
  const context = { serverId: 'host-a', workspaceId: 'session', openPaths: ['one.md', 'two.md'], focus: 'main/one', focusedPath: 'one.md' };
  store.observe(context); const first = store.get('host-a', 'session')!;
  store.dismiss(first); store.observe(context);
  assert.equal(store.get('host-a', 'session'), undefined);
  store.observe({ ...context, focus: 'explorer', focusedPath: undefined });
  assert.equal(store.get('host-a', 'session'), undefined);
  store.observe(context); assert.ok(store.get('host-a', 'session')!.revision > first.revision);
  store.observe({ ...context, workspaceId: 'other-session', focusedPath: 'two.md' });
  store.observe({ ...context, serverId: 'host-b', focusedPath: 'two.md' });
  assert.equal(store.get('host-a', 'session')?.path, 'one.md');
  assert.equal(store.get('host-b', 'session')?.path, 'two.md');
  store.observe({ ...context, openPaths: ['two.md'], focusedPath: undefined, focus: 'chat' });
  assert.equal(store.get('host-a', 'session'), undefined, 'closing a file invalidates its remembered selection');
});

test('mobile preview selection survives dismissal and Workbench focus until a new explicit file selection', () => {
  const store = new NativeFileSelections();
  const base = { serverId: 'host', workspaceId: 'session', openPaths: ['one.md', 'two.md'] };
  store.observe({ ...base, focus: 'main/one', focusedPath: 'one.md' });
  store.observe({ ...base, focus: 'sheet/two', focusedPath: 'two.md', preview: true });
  store.observe({ ...base, openPaths: ['one.md'], focus: 'main/one', focusedPath: 'one.md' });
  assert.equal(store.get('host', 'session')?.path, 'two.md', 'dismissing the preview must not select the uncovered old file');
  store.observe({ ...base, openPaths: ['one.md'], focus: 'explorer', focusedPath: 'one.md', passive: true });
  assert.equal(store.get('host', 'session')?.path, 'two.md');
  const selected = store.get('host', 'session')!;
  store.dismiss(selected);
  store.observe({ ...base, openPaths: ['one.md'], focus: 'explorer', focusedPath: 'one.md', passive: true });
  assert.equal(store.get('host', 'session'), undefined, 'passive pane discovery cannot replace manual selection');
  store.observe({ ...base, openPaths: ['one.md'], focus: 'main/one', focusedPath: 'one.md' });
  assert.equal(store.get('host', 'session')?.path, 'one.md');
  store.observe({ ...base, openPaths: [], focus: 'chat' });
  assert.equal(store.get('host', 'session'), undefined, 'persistent file tabs still clear when closed');
});

function fixture() {
  const file = (path: string) => ({ tabId: 'file:' + path, target: { kind: 'file', path } });
  const state: any = { layoutByWorkspace: { 'host/session': { focusedPaneId: 'main', root: { kind: 'group', group: { children: [
    { kind: 'pane', pane: { id: 'main', focusedTabId: 'file:one.md', tabs: [file('one.md'), file('two.md')] } },
    { kind: 'pane', pane: { id: 'explorer', focusedTabId: 'workbench', tabs: [{ tabId: 'workbench', target: { kind: 'plugin', pluginId: 'workspace-workbench-paseo' } }] } },
  ] } } } }, sheetsByWorkspace: {} };
  const modules: NativeFileModules = { layouts: { getState: () => state, subscribe: () => () => {} },
    sessions: { getState: () => ({ sessions: { host: { workspaces: new Map([['session', { id: 'session' }]]) } } }), subscribe: () => () => {} },
    route: path => path === '/current' ? { serverId: 'host', workspaceId: 'session' } : { serverId: 'different', workspaceId: 'session' },
    workspaceKey: ({ workspaceId }) => workspaceId, persistenceKey: ({ serverId, workspaceId }) => serverId + '/' + workspaceId };
  return { modules, state, file };
}
test('native pane and compact sheets return the active file without guessing another host or pane', () => {
  const { modules, state, file } = fixture();
  assert.equal(readNativeFileContext(modules, '/current')?.focusedPath, 'one.md');
  state.layoutByWorkspace['host/session'].focusedPaneId = 'explorer';
  assert.equal(readNativeFileContext(modules, '/current')?.focusedPath, 'one.md', 'visible file remains available when Workbench takes Explorer focus');
  state.sheetsByWorkspace['host/session'] = [{ tab: file('two.md') }];
  assert.equal(readNativeFileContext(modules, '/current')?.focusedPath, 'two.md');
  assert.equal(readNativeFileContext(modules, '/other'), undefined);
  state.layoutByWorkspace['host/session'].root = { kind: 'new-unknown-layout' };
  assert.equal(readNativeFileContext(modules, '/current'), undefined, 'unsupported client layouts fail closed');
});

test('private module discovery rejects absent or ambiguous exports', () => {
  assert.throws(() => nativeFileModuleIds(''), /unavailable/);
  const source = [
    ['useWorkspaceLayoutStore', 'findPaneById', 'collectAllTabs'], ['parseHostWorkspaceRouteFromPathname'],
    ['normalizeWorkspaceOpaqueId', 'resolveWorkspaceMapKeyByIdentity'], ['buildWorkspaceTabPersistenceKey'], ['useSessionStore', 'normalizeWorkspaceDescriptor'],
  ].map((names, id) => `__d(function(){${names.map(name => '_e.' + name + '=1;').join('')}},${id},[]);`).join('\n');
  assert.equal(nativeFileModuleIds(source).layout, 0);
  assert.throws(() => nativeFileModuleIds(source + source), /unavailable/);
});

test('entry discovery ignores lazy attachment scripts and rejects another origin or an ambiguous main bundle', () => {
  const base = 'https://workbench.example/paseo/';
  const entry = { src: '/paseo/_expo/static/js/web/index-ab123.js', defer: true };
  const lazy = [{ src: '/paseo/_expo/static/js/web/native-file-attachment-store-ab12.js' }, { src: '/paseo/_expo/static/js/web/index-ff22.js' }];
  assert.equal(nativeFileEntryUrl([entry, ...lazy], base), 'https://workbench.example' + entry.src);
  assert.throws(() => nativeFileEntryUrl([{ src: 'https://other.example/_expo/static/js/web/index-ab123.js' }], base), /unavailable/);
  assert.throws(() => nativeFileEntryUrl([entry, { ...entry, src: '/_expo/static/js/web/index-ff22.js' }], base), /unavailable/);
});

test('file-browser matching uses path boundaries and includes explicitly selected read-only files', () => {
  assert.equal(nativeFileRelativePath('nested/../报告.md', '/project', '/project'), '报告.md');
  assert.equal(nativeFileRelativePath('/project-other/file', '/project', '/project'), undefined);
  assert.equal(nativeFileRelativePath('C:\\Work\\File.txt', 'C:\\Work', 'c:\\work'), 'File.txt');
  assert.equal(nativeFileRelativePath('.workspace/验证结果.md', '/project', '/project'), '.workspace/验证结果.md');
  assert.equal(nativeFileRelativePath('.workspace-workbench/worktrees/a/报告.md', '/project', '/project'), '.workspace-workbench/worktrees/a/报告.md');
  assert.equal(nativeFileRelativePath('.workbench-transfer-private/data', '/project', '/project'), undefined);
  assert.equal(nativeFileRelativePath('/worktrees/a/report.md', '/project', '/worktrees/a'), 'report.md');
});

test('native export binds the real native workspace, rejects escapes and detects a changed file between chunks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wb-native-export-'));
  const directory = join(root, 'project'); await mkdir(directory);
  await writeFile(join(directory, '报告.md'), '第一版'); await writeFile(join(root, 'outside'), 'private');
  await symlink(join(root, 'outside'), join(directory, 'escape'));
  const calls: any[] = [];
  const host = { run: async (work: any) => work({ workspaces: { ref: (id: string) => ({ refresh: async () => id === 'native-session' ? { id, workspaceDirectory: directory } : null }) } }, {
    getLastServerInfoMessage: () => ({ serverId: 'host' }),
    requestDownloadToken: async (...args: any[]) => { calls.push(args); return { token: 'fixture-token' }; },
  }) } as unknown as HostConnection;
  const request = (path: string, extra: any = {}) => nativeFileRequest.parse({ workspaceId: 'native-session', action: 'download', path, ...extra });
  try {
    const metadata: any = await handleNativeFile(host, request('报告.md'));
    assert.equal(metadata.name, '报告.md'); assert.equal(metadata.size, Buffer.byteLength('第一版'));
    assert.deepEqual(calls, [[directory, '报告.md']], 'root is derived from the native session, never a client-supplied directory');
    const selected:any=await handleNativeFile(host,request('报告.md',{action:'stat',serverId:'host'}));
    assert.equal(selected.revision,metadata.revision);assert.equal(selected.serverId,'host');
    assert.equal(calls.length,1,'preparing an outbound reference issues no download token');
    const outbound={source:'native' as const,serverId:'host',workspaceId:'native-session',path:'报告.md',version:selected.revision};
    assert.equal(Buffer.from((await readNativeOutboundFile(host,outbound,0)).data,'base64').toString(),'第一版');
    await assert.rejects(readNativeOutboundFile(host,{...outbound,serverId:'other-host'},0),/宿主不匹配/);
    const chunk: any = await handleNativeFile(host, request('报告.md', { action: 'chunk', revision: metadata.revision }));
    assert.equal(Buffer.from(chunk.base64, 'base64').toString(), '第一版');
    await writeFile(join(directory, '报告.md'), '已经变化的第二版');
    await assert.rejects(readNativeOutboundFile(host,outbound,0),/改变/);
    await assert.rejects(handleNativeFile(host, request('报告.md', { action: 'chunk', revision: metadata.revision })), /改变/);
    for (const path of ['../outside', join(root, 'outside'), 'escape']) await assert.rejects(handleNativeFile(host, request(path)), /工作区内/);
    await assert.rejects(handleNativeFile(host, request('报告.md', { workspaceId: 'unknown' })), /工作区不可用/);
    assert.equal(calls.length, 1, 'rejected and chunk-only requests issue no download token');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('revealing a nested file reads its parent pages and a late reveal cannot replace manual selection', async () => {
  const tree = new FilesTreeState('native-reveal-test', 'main');
  const entry = (path: string) => ({ name: path.split('/').at(-1)!, path, kind: 'file' as const, size: 1, modifiedAt: 1, version: 'v1', protected: false, repository: false });
  const calls: any[] = [];
  const rpc = async (input: any) => { calls.push(input); return { workspaceId: 'main', instance: 'one', path: input.path, version: 'v1', entries: [entry(input.cursor ? 'folder/wanted' : 'folder/first')], ...(input.cursor ? {} : { cursor: 'next' }) }; };
  tree.filter = 'unrelated';
  assert.equal(await tree.reveal('folder/wanted', rpc, () => true), true);
  assert.equal(tree.root, 'folder'); assert.equal(tree.filter, ''); assert.deepEqual([...tree.selected], ['folder/wanted']);
  assert.ok(calls.every(call => call.path === 'folder'), 'reveal does not scan other directories');
  let finish!: (value: any) => void, current = true;
  const pending = tree.reveal('other/wanted', () => new Promise(resolve => { finish = resolve; }), () => current);
  current = false; tree.selected = new Set(['manual']);
  finish({ workspaceId: 'main', instance: 'one', path: 'other', version: 'v1', entries: [entry('other/wanted')] });
  assert.equal(await pending, false); assert.deepEqual([...tree.selected], ['manual']);
});

test('native save chooses a destination before RPC and fences bad-host or changed-chunk results', async () => {
  const web = globalThis as any, original = web.showSaveFilePicker;
  const events: string[] = [], target = { serverId: 'host', workspaceId: 'native-session', path: 'report.md', revision: 1 };
  const bytes = Buffer.from('download content'), revision = 'a'.repeat(64);
  let host = 'host', bad = false;
  web.showSaveFilePicker = async () => { events.push('picker'); return { createWritable: async () => { events.push('writer'); return { write: async () => { events.push('write'); }, close: async () => { events.push('close'); }, abort: async () => { events.push('abort'); } }; } }; };
  const rpc = async (input: any) => {
    events.push(input.action);
    return input.action === 'download' ? { name: 'report.md', serverId: host, revision, size: bytes.length, url: '/api/files/download?token=fixture' }
      : { offset: 0, size: bytes.length, revision, base64: bytes.toString('base64'), sha256: bad ? 'b'.repeat(64) : checksum(bytes) };
  };
  try {
    assert.equal(await saveNativeFile(target, rpc, () => {}), 'complete');
    assert.deepEqual(events, ['picker', 'download', 'writer', 'chunk', 'write', 'close']);
    events.length = 0; host = 'another-host';
    await assert.rejects(saveNativeFile(target, rpc, () => {}), /不匹配/); assert.deepEqual(events, ['picker', 'download']);
    events.length = 0; host = 'host'; bad = true;
    await assert.rejects(saveNativeFile(target, rpc, () => {}), /校验失败/); assert.deepEqual(events, ['picker', 'download', 'writer', 'chunk', 'abort']);
    events.length = 0; web.showSaveFilePicker = async () => { throw new DOMException('cancel', 'AbortError'); };
    assert.equal(await saveNativeFile(target, rpc, () => {}), 'cancelled'); assert.deepEqual(events, []);
  } finally { web.showSaveFilePicker = original; }
});
