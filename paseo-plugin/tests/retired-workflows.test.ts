import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, realpathSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withProject } from '../server/projects.ts';
import { allAgentBindings } from '../server/legacy-session-links.ts';
import { registerAgentIntegration } from '../server/agent-integration.ts';
import { liveAgentIdentity } from '../server/agent-identity.ts';
import { writeState, readState } from '../server/session-state.ts';
test('native lifecycle never resumes retired tasks or flushes saved parent notifications; history bytes remain intact', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'wb-retired-'))), config = join(root, 'project.json');
    const previous = process.env.WORKSPACE_WORKBENCH_CONFIG;
    process.env.WORKSPACE_WORKBENCH_CONFIG = config;
    writeFileSync(config, JSON.stringify({ sourceRoot: root, stateRoot: join(root, 'state'), workspaceRoot: join(root, 'workspaces') }));
    mkdirSync(join(root, 'state', 'reviews'), { recursive: true });
    const file = join(root, 'state', 'agent-bindings.json'), raw = JSON.stringify({ schemaVersion: 'workspace.workbench.agent-bindings/v1', future: { keep: true }, bindings: [{ workspaceId: 'old', agentId: 'historical', paseoWorkspaceId: 'native', cwd: root, provider: 'codex', createdAt: 'then', updatedAt: 'then', relationship: 'child', parentAgentId: 'parent', pendingNotifications: [{ key: 'pending', message: 'saved task complete' }], handoff: { goal: 'history' }, unknown: { keep: true } }] });
    writeFileSync(file, raw);
    writeFileSync(join(root, 'state', 'reviews', 'old.json'), 'malformed retired review');
    const events = new Map<string, Function>(), methods: string[] = [], server: any = { before: () => () => { }, handle: (contract: any) => { methods.push(contract.name); }, on: (name: string, handler: Function) => { events.set(name, handler); return () => { events.delete(name); }; } };
    const cleanup = registerAgentIntegration(server);
    try {
        await withProject({ projectConfig: config }, async () => {
            assert.equal(allAgentBindings()[0].handoff?.goal, 'history');
            writeState('session:historical', { token: 'native-token' });
            writeState('context:native-token', { agentId: 'historical', cwd: root, future: 'keep' });
            const agent = { id: 'historical', cwd: root, title: 'Native title' }, context = { paseo: { agents: { ref() { throw Error('lifecycle must not send or refresh a worker'); } } } };
            await events.get('agent.turn_started')!({ agent, turnId: 'same' }, context);
            await events.get('agent.turn_ended')!({ agent, turnId: 'same', outcome: { kind: 'failed', error: { message: 'Selected model is at capacity' } } }, context);
            assert.equal(readState<any>('context:native-token').title, 'Native title');
            assert.equal(readState<any>('context:native-token').future, 'keep');
        });
        assert.deepEqual(methods, ['workspace.workbench.agent_context']);
        assert.equal(events.has('agent.permission_requested'), false);
        assert.equal(readFileSync(file, 'utf8'), raw);
        assert.equal(readFileSync(join(root, 'state', 'reviews', 'old.json'), 'utf8'), 'malformed retired review');
    }
    finally {
        if (previous === undefined)
            delete process.env.WORKSPACE_WORKBENCH_CONFIG;
        else
            process.env.WORKSPACE_WORKBENCH_CONFIG = previous;
        cleanup();
        assert.equal(events.size, 0);
        rmSync(root, { recursive: true, force: true });
    }
});
test('historical execution credentials cannot become an interactive identity', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'wb-retired-identity-'))), config = join(root, 'project.json');
    writeFileSync(config, JSON.stringify({ sourceRoot: root, stateRoot: root, workspaceRoot: root }));
    const previous = process.env.WORKSPACE_WORKBENCH_CONFIG;
    process.env.WORKSPACE_WORKBENCH_CONFIG = config;
    try {
        await withProject({ projectConfig: config }, async () => {
            writeState('context:old-worker', { agentId: 'worker', cwd: root, workspaceId: 'old' });
            assert.equal(await liveAgentIdentity('old-worker', { agents: { ref() { throw Error('retired identity must reject locally'); } } } as any), null);
        });
    }
    finally {
        if (previous === undefined)
            delete process.env.WORKSPACE_WORKBENCH_CONFIG;
        else
            process.env.WORKSPACE_WORKBENCH_CONFIG = previous;
        rmSync(root, { recursive: true, force: true });
    }
});
