import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { handleIntegration } from '../server/workspace-integration.ts';
import { withProject } from '../server/projects.ts';
import { workspaceIntegration } from '../shared/workspace-integration.ts';
const routerPath: string = '../shared/mcp-router.mjs';
const { handle } = await import(routerPath);
import { observerQuery } from '../shared/observer.ts';

async function fixture(run: (f: any) => Promise<void>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wb-integration-transport-'))), previous = process.env.WORKBENCH_EXPERIMENTAL_INTEGRATION;
  const previousRegistry = process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY, previousHome=process.env.PASEO_HOME;process.env.PASEO_HOME=root;
  const config = join(root, 'project.json'); mkdirSync(join(root, 'repo'));
  writeFileSync(config, JSON.stringify({ schemaVersion: 1, project: { id: 'fixture' }, sourceRoot: root, stateRoot: join(root, 'state'), workspaceRoot: join(root, 'workspaces'), socketPath: join(root, 's.sock'), discovery: { mode: 'manual' }, repositories: [{ id: 'repo', path: 'repo' }], management: { enabled: true } }));
  const registry = join(root, 'registry.json'); writeFileSync(registry, JSON.stringify({ configs: [config] })); process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY = registry;
  const caller: any = { id: 'current', cwd: root, workspaceId: 'current-native', title: 'Current', features: [{ id: 'plan_mode', type: 'toggle', value: false }] };
  const source: any = { id: 'source-agent', cwd: root, workspaceId: 'source-native', title: 'Source', archivedAt: '2026-12-01' };
  const calls: any[] = [], messages: any[] = [{ seqStart: 1, item: { type: 'reasoning', text: 'private reasoning' } }, { seqStart: 2, item: { type: 'user_message', text: '来源需求' } }, { seqStart: 3, item: { type: 'assistant_message', text: '来源决定' } }];
  const sessions = [{ agentId: source.id, hostWorkspaceId: source.workspaceId, name: 'Source' }];
  const record: any = { operationId: 'a'.repeat(64), workspaceId: 'target', state: 'ready', sources: [{ id: 'source', instanceKey: 'source:instance', displayName: 'Source Workspace', sessions }] };
  const paseo: any = { agents: { ref: (id: string) => ({ refresh: async () => ({ agent: id === caller.id ? caller : id === source.id ? source : null }), timeline: { refetch: async () => ({ entries: messages, epoch: 'epoch', startCursor: { epoch: 'epoch', seq: 1 }, hasOlder: false }) } }) } };
  const read: any = async (input: any) => {
    calls.push(input);
    if (input.method === 'files.request') return { ok: true, result: { tasks: [] } };
    if (input.method === 'workspace.detail') return { ok: true, result: { workspace: { id: 'source', instanceKey: 'source:instance', creator: { agentId: source.id } } } };
    return { ok: true, result: input.params.request.action === 'history' ? { sources: record.sources } : record };
  };
  const input = (extra: any) => workspaceIntegration.input.parse({ projectConfig: config, agentId: caller.id, action: 'status', operationId: record.operationId, ...extra });
  try { process.env.WORKBENCH_EXPERIMENTAL_INTEGRATION = '1'; await withProject({ projectConfig: config }, () => run({ root, caller, source, paseo, read, calls, record, input })); }
  finally { if(previousHome===undefined)delete process.env.PASEO_HOME;else process.env.PASEO_HOME=previousHome; if (previous === undefined) delete process.env.WORKBENCH_EXPERIMENTAL_INTEGRATION; else process.env.WORKBENCH_EXPERIMENTAL_INTEGRATION = previous; if (previousRegistry === undefined) delete process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY; else process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY = previousRegistry; rmSync(root, { recursive: true, force: true }); }
}

test('disabled experiment denies mutations before any host/backend access; read recovery remains available', () => fixture(async ({ input, paseo, read, calls }) => {
  delete process.env.WORKBENCH_EXPERIMENTAL_INTEGRATION;
  const result = await handleIntegration(input({ action: 'start' }), { paseo }, read); assert.equal(result.ok, false); assert.equal(result.error!.code, 'integration_disabled'); assert.equal(calls.length, 0);
  assert.equal((await handleIntegration(input({ action: 'status' }), { paseo }, read)).ok, true);
  assert.equal(observerQuery.input.safeParse({ method: 'integration.request', params: {} }).success, false, 'raw observer transport cannot bypass the private integration handler');
}));

test('live planning state is checked again at application boundary and never changed', () => fixture(async ({ input, paseo, read, caller, calls }) => {
  caller.features[0].value = true;
  const result = await handleIntegration(input({ action: 'apply' }), { paseo }, read); assert.equal(result.error!.code, 'integration_execution_required'); assert.equal(calls.length, 0); assert.equal(caller.features[0].value, true);
  caller.features = []; assert.equal((await handleIntegration(input({ action: 'continue' }), { paseo }, read)).error!.code, 'integration_execution_required');
}));

test('switching into plan mode while waiting for task checks prevents application dispatch', () => fixture(async ({ input, paseo, read, caller, calls }) => {
  const result = await handleIntegration(input({ action: 'apply' }), { paseo }, read, async () => { caller.features[0].value = true; return { tasks: [] }; });
  assert.equal(result.ok, false); assert.equal(result.error!.code, 'integration_execution_required');
  assert.equal(calls.filter((c: any) => c.method === 'integration.request' && c.params.request.action === 'apply').length, 0);
}));

test('source history uses frozen links, reads archived public messages and refuses unrelated or moved sessions', () => fixture(async ({ input, paseo, read, source }) => {
  const result = await handleIntegration(input({ action: 'history', sourceAgentId: 'source-agent' }), { paseo }, read);
  assert.equal(result.ok, true); assert.equal((result.result as any).archived, true); assert.equal((result.result as any).items.length, 2); assert.doesNotMatch(JSON.stringify(result), /private reasoning/);
  assert.equal((await handleIntegration(input({ action: 'history', sourceAgentId: 'unrelated' }), { paseo }, read)).error!.code, 'integration_history_denied');
  source.workspaceId = 'moved'; assert.equal((await handleIntegration(input({ action: 'history', sourceAgentId: 'source-agent' }), { paseo }, read)).error!.code, 'integration_history_unavailable');
}));

test('start records verified source-session identities without copying settings or posting messages', () => fixture(async ({ input, paseo, read, calls }) => {
  // Active task checks use the existing observer; a target without a bound
  // worker/review performs no host writes. Route those task reads in this test.
  const result = await handleIntegration(input({ action: 'start', requestId: 'start-1', workspaceId: 'target', instanceKey: 'target:instance', sources: [{ id: 'source', instanceKey: 'source:instance' }] }), { paseo }, read, async () => ({ tasks: [] }));
  assert.equal(result.ok, true, JSON.stringify(result));
  const start = calls.find((c: any) => c.method === 'integration.request' && c.params.request.action === 'start');
  assert.deepEqual(start.params.sessions['source:instance'], [{ agentId: 'source-agent', hostWorkspaceId: 'source-native', name: 'Source' }]);
  assert.equal('settings' in start.params, false);
}));

test('MCP catalog is unchanged by default; opt-in adds one tool and preserves reviewer tool scope', async () => {
  const previous = process.env.WORKBENCH_EXPERIMENTAL_INTEGRATION, previousHome=process.env.PASEO_HOME;delete process.env.PASEO_HOME;
  try {
    delete process.env.WORKBENCH_EXPERIMENTAL_INTEGRATION;
    const off = await handle({ method: 'tools/list' }, {}, { role: 'interactive' });
    assert.equal(off.tools.some((t: any) => t.name === 'workbench_workspace_integrate'), false);
    process.env.WORKBENCH_EXPERIMENTAL_INTEGRATION = '1';
    const on = await handle({ method: 'tools/list' }, {}, { role: 'interactive' });
    assert.deepEqual(on.tools.slice(0, -1), off.tools); assert.equal(on.tools.at(-1).name, 'workbench_workspace_integrate');
    assert.equal(on.tools.at(-1).annotations.readOnlyHint, false);
    for (const role of ['reviewer', 'execution-report']) assert.equal((await handle({ method: 'tools/list' }, {}, { role })).tools.some((t: any) => t.name === 'workbench_workspace_integrate'), false);
  } finally { if(previousHome===undefined)delete process.env.PASEO_HOME;else process.env.PASEO_HOME=previousHome; if (previous === undefined) delete process.env.WORKBENCH_EXPERIMENTAL_INTEGRATION; else process.env.WORKBENCH_EXPERIMENTAL_INTEGRATION = previous; }
});
