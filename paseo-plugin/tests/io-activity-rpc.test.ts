import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleIoActivity } from '../server/io/rpc.ts';
import { sharedIoStore, closeIoStore } from '../server/io/store.ts';
import { withIo } from '../server/io/context.ts';

test('the export RPC returns a named JSON document with retained history and does not record its own reads', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'wb-io-rpc-')));
    const previousRegistry = process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;
    const previousIoRoot = process.env.WORKBENCH_IO_ROOT;
    const project = join(root, 'project');
    mkdirSync(project);
    const config = join(project, 'project.json');
    writeFileSync(config, JSON.stringify({ schemaVersion: 1, sourceRoot: project, stateRoot: join(root, 'state'), project: { id: 'export-fixture' }, repositories: [] }));
    const registry = join(root, 'projects.json');
    writeFileSync(registry, JSON.stringify({ configs: [config] }));
    process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY = registry;
    process.env.WORKBENCH_IO_ROOT = join(root, 'recording');
    closeIoStore();
    try {
        const store = sharedIoStore();
        store.record({ id: 'history', source: 'git', trigger: 'focus', project: config, at: Date.now() - 2 * 86400_000, kind: 'git', operation: 'git status', durationMs: 3, queueMs: 0 });
        const input = { projectConfig: config, scope: 'project', minutes: 15, action: 'export' };
        const result = withIo(store, { source: 'activity', trigger: 'manual', project: config }, () => handleIoActivity(input));
        assert.ok('name' in result && 'text' in result);
        assert.equal(result.name, 'workbench-io-activity.json');
        assert.equal(typeof result.text, 'string');
        const document = JSON.parse(result.text);
        assert.equal(document.format, 'workbench-io-export');
        assert.equal(document.project, config);
        assert.equal(document.groups.reduce((total: number, row: { actual: number }) => total + row.actual, 0), 1);
        const snapshot = handleIoActivity({ ...input, action: 'snapshot' });
        assert.ok('totals' in snapshot);
        assert.equal(snapshot.totals.actual, 0, 'the export and snapshot add no I/O records in the current window');
    } finally {
        closeIoStore();
        if (previousRegistry === undefined) delete process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;
        else process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY = previousRegistry;
        if (previousIoRoot === undefined) delete process.env.WORKBENCH_IO_ROOT;
        else process.env.WORKBENCH_IO_ROOT = previousIoRoot;
        rmSync(root, { recursive: true, force: true });
    }
});
