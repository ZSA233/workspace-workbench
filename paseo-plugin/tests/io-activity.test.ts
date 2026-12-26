import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, writeFileSync, rmSync, statSync, readFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IoStore } from '../server/io/store.ts';
import { withIo, withoutIo, ioReuse } from '../server/io/context.ts';
import { readFile, lstat, opendir, open } from '../server/io/fs-promises.ts';
import { Git } from '../server/backend/git.ts';
import { Service } from '../server/backend/service.ts';
import { loadConfig } from '../server/backend/config.ts';
const fixture = () => { const root = realpathSync(mkdtempSync(join(tmpdir(), 'wb-io-'))); return { root, path: join(root, 'io.sqlite'), close: () => rmSync(root, { recursive: true, force: true }) }; };
const event = (at: number) => ({ id: 'root', source: 'git', trigger: 'focus' as const, project: '/fixture/project.json', at, kind: 'git' as const, operation: 'git status', durationMs: 5, queueMs: 2 });
test('durable minute counts separate actual, reuse and joins; metadata keeps root identity across restart', async () => {
    const f = fixture();
    let now = 1800000000000;
    let store = new IoStore(f.path, () => now);
    try {
        for (let i = 0; i < 100; i++)
            store.record(event(now));
        store.record({ ...event(now), id: 'second', source: 'sessions', disposition: 'joined', producer: 'root' });
        store.record({ ...event(now), disposition: 'reused' });
        store.flush();
        const before = store.snapshot('/fixture/project.json');
        assert.equal(before.totals.actual, 100);
        assert.equal(before.totals.joined, 1);
        assert.equal(before.totals.reused, 1);
        assert.equal(before.totals.durationMs, 510);
        assert.equal(before.peak, 100);
        assert.ok(before.details.some(d => d.id === 'root' && d.consumers.includes('sessions')));
        store.close();
        now += 120000;
        store = new IoStore(f.path, () => now);
        const restarted = store.snapshot('/fixture/project.json');
        assert.equal(restarted.totals.actual, 100);
        assert.ok(restarted.minutes.some(m => m.actual === null), 'restart gaps must not appear as zero');
    }
    finally {
        store.close();
        f.close();
    }
});
test('real file calls, FileHandle reads and Git subprocess executions are counted without payloads or argv', async () => {
    const f = fixture(), store = new IoStore(f.path), file = join(f.root, 'secret-file');
    writeFileSync(file, 'TOP_SECRET_BODY');
    try {
        execFileSync('git', ['init', '-q', f.root]);
        await withIo(store, { id: 'focus', source: 'git', trigger: 'focus', project: 'fixture', workspace: 'main' }, async () => {
            await readFile(file);
            await lstat(file);
            const handle = await open(file, 'r');
            await handle.read(Buffer.alloc(4), 0, 4, 0);
            await handle.close();
            for await (const _ of await opendir(f.root))
                break;
            await new Git(f.root).run(['status', '--short']);
            await assert.rejects(new Git(f.root).run(['bad-secret-argument']));
            ioReuse('git', 'snapshot', 'reused');
        });
        const data = store.snapshot('fixture');
        assert.equal(data.groups.filter(g => g.kind === 'git').reduce((n, g) => n + g.actual, 0), 2);
        assert.equal(data.totals.failures, 1);
        assert.ok(data.groups.some(g => g.operation === 'handle.read' && g.knownBytes === 1 && g.bytes === 4));
        assert.ok(data.groups.some(g => g.operation === 'directory.read'));
        assert.equal(data.totals.reused, 1);
        assert.ok(!JSON.stringify(data).includes('TOP_SECRET_BODY'));
        assert.ok(!JSON.stringify(data).includes('bad-secret-argument'));
        assert.ok(data.details.every(d => d.trigger === 'focus'));
        assert.ok(data.details.some(d => d.operation === 'git status' && d.repository === f.root));
    }
    finally {
        store.close();
        f.close();
    }
});
test('idle snapshots and suppressed monitor reads make no new records or recurring writes', async () => {
    const f = fixture(), store = new IoStore(f.path);
    try {
        store.record(event(Date.now()));
        store.flush();
        const before = statSync(f.path).mtimeMs, raw = readFileSync(f.path);
        await withoutIo(() => withIo(store, { project: 'fixture' }, () => readFile(f.path)));
        for (let i = 0; i < 4; i++)
            assert.equal(store.snapshot().totals.actual, 1);
        await new Promise(r => setTimeout(r, 850));
        assert.equal(statSync(f.path).mtimeMs, before);
        assert.deepEqual(readFileSync(f.path), raw);
        assert.equal((store as any).timer, undefined);
    }
    finally {
        store.close();
        f.close();
    }
});
test('disabled recording, finite detailed capture, retention and a real size cap are enforced', () => {
    const f = fixture();
    let now = 1800000000000;
    const store = new IoStore(f.path, () => now);
    try {
        store.record(event(now));
        store.flush();
        store.update({ enabled: false });
        store.record(event(now));
        assert.equal(store.snapshot().totals.actual, 1);
        assert.throws(() => store.update({ detailUntil: now + 600001 }), /invalid/);
        store.update({ enabled: true, retentionDays: 1, maxBytes: 4 * 1024 * 1024, detailUntil: now + 600000 });
        now += 2 * 86400000;
        store.record(event(now));
        assert.equal(store.snapshot(undefined, 1440).totals.actual, 1);
        assert.ok(store.snapshot().settings.detailUntil < now);
        assert.ok(statSync(f.path).size <= 4 * 1024 * 1024);
    }
    finally {
        store.close();
        f.close();
    }
});
test('recording failure is fail-open for business I/O and buffers stay bounded', async () => {
    const f = fixture();
    const blocker = join(f.root, 'file');
    writeFileSync(blocker, 'x');
    const store = new IoStore(join(blocker, 'io.sqlite'));
    try {
        await withIo(store, { project: 'fixture' }, () => readFile(blocker));
        for (let i = 0; i < 3000; i++)
            store.record({ ...event(Date.now()), operation: 'op' + i });
        store.flush();
        assert.ok((store as any).pending.size <= 512);
        assert.match((store as any).error, /recording/);
    }
    finally {
        store.close();
        f.close();
    }
});
test('actual shared repository demand counts one producer and monitor snapshots trigger no Git', async () => {
    const f = fixture(), repo = join(f.root, 'repo');
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
    git('init', '-qb', 'main');
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.invalid');
    writeFileSync(join(repo, 'file'), 'base');
    git('add', '.');
    git('commit', '-qm', 'base');
    const config = join(f.root, 'project.json');
    writeFileSync(config, JSON.stringify({ schemaVersion: 1, project: { id: 'io' }, sourceRoot: f.root, stateRoot: join(f.root, 'state'), workspaceRoot: join(f.root, 'workspaces'), repositories: [{ id: 'repo', path: 'repo' }], discovery: { mode: 'manual' }, management: { enabled: true } }));
    const store = new IoStore(f.path), service = new Service(loadConfig(config), 'test', { io: store });
    try {
        await service.handle('workspace.list');
        await Promise.all(Array.from({ length: 20 }, (_, i) => withIo(store, { id: 'request' + i, project: config, source: i ? 'sessions' : 'git', trigger: 'focus' }, () => service.handle('observer.versions', { workspaceIds: ['main'], demand: true }))));
        const data = store.snapshot(config);
        const commands = data.groups.filter(g => g.kind === 'git' && g.actual);
        assert.equal(commands.filter(g => g.operation === 'git status').reduce((n, g) => n + g.actual, 0), 1);
        assert.ok(data.totals.joined >= 19);
        const before = (service.health() as any).git.commands;
        for (let i = 0; i < 5; i++)
            store.snapshot(config);
        await new Promise(r => setTimeout(r, 100));
        assert.equal((service.health() as any).git.commands, before);
    }
    finally {
        await service.close();
        store.close();
        f.close();
    }
});
test('a large burst batches 100,000 API events into one aggregate transaction', () => {
    const f = fixture(), store = new IoStore(f.path);
    try {
        const at = Date.now();
        for (let i = 0; i < 100000; i++)
            store.record({ ...event(at), kind: 'file', operation: 'lstat' });
        const result = store.snapshot();
        assert.equal(result.totals.actual, 100000);
        assert.equal(result.storage.flushes, 1);
        assert.equal(result.groups.length, 1);
        assert.ok(result.storage.bytes < 256 * 1024);
        assert.equal((store as any).timer, undefined);
    }
    finally {
        store.close();
        f.close();
    }
});
test('capacity eviction is visible and does not turn truncated history into zero activity', () => {
    const f = fixture(), store = new IoStore(f.path);
    try {
        store.update({ maxBytes: 4 * 1024 * 1024 });
        const at = Date.now();
        for (let batch = 0; batch < 5; batch++) {
            for (let i = 0; i < 500; i++)
                store.record({ ...event(at), operation: `operation-${batch}-${i}` });
            store.flush();
        }
        const data = store.snapshot();
        assert.ok(data.storage.dropped > 0);
        assert.ok(data.storage.bytes <= 4 * 1024 * 1024);
        assert.ok(data.minutes.some(m => m.actual === null));
    }
    finally {
        store.close();
        f.close();
    }
});


test('an unrelated existing database is preserved and recording fails open', async()=>{
 const f=fixture();const db=new DatabaseSync(f.path);db.exec("CREATE TABLE settings(value TEXT);INSERT INTO settings VALUES('unrelated history')");db.close();const original=readFileSync(f.path),store=new IoStore(f.path);
 try{await withIo(store,{project:'fixture'},()=>readFile(f.path));store.flush();assert.throws(()=>store.snapshot(),/unrecognized/);assert.deepEqual(readFileSync(f.path),original);}finally{store.close();f.close();}
});


test('a shared root retains distinct Workspace and repository identities in its details',()=>{
 const f=fixture(),store=new IoStore(f.path);try{const at=Date.now();store.record({...event(at),workspace:'one',repository:'/repo-one'});store.record({...event(at),workspace:'two',repository:'/repo-two'});const data=store.snapshot();assert.equal(data.totals.actual,2);assert.equal(data.details.length,2);assert.deepEqual(new Set(data.details.map(d=>d.repository)),new Set(['/repo-one','/repo-two']));}finally{store.close();f.close();}
});


test('explicit export includes retained history beyond the dashboard window',()=>{
 const f=fixture();let at=Date.now();const store=new IoStore(f.path,()=>at);try{store.record(event(at));store.flush();at+=2*86400_000;assert.equal(store.snapshot().totals.actual,0);const exported=store.exportRecords('/fixture/project.json');assert.equal(exported.groups.length,1);assert.equal(exported.details.length,1);}finally{store.close();f.close();}
});

test('metadata worker coalesces a burst of reads, persists its last counters on close and excludes file contents', async () => {
    const f = fixture();
    const config = join(f.root, 'project.json');
    writeFileSync(config, JSON.stringify({ schemaVersion: 1, project: { id: 'telemetry' }, sourceRoot: f.root,
        stateRoot: join(f.root, 'state'), workspaceRoot: join(f.root, 'workspaces'),
        discovery: { mode: 'manual' }, repositories: [] }));
    const { ObservationRecords } = await import('../server/backend/observation-records.ts');
    const settings = loadConfig(config);
    const io = new IoStore(f.path);
    const reader = new ObservationRecords(() => settings);
    try {
        mkdirSync(settings.recordsRoot, { recursive: true });
        writeFileSync(join(settings.recordsRoot, 'item.json'), JSON.stringify({
            schemaVersion: 1, id: 'item', treePath: join(settings.treesRoot, 'item'),
            taskBrief: 'DO_NOT_LOG_THE_TASK', repositories: [],
        }));
        for (let n = 0; n < 40; n++) {
            const item = await withIo(io, { id: 'read-' + n, project: config, source: 'sessions', trigger: 'open' },
                () => reader.request('get', { workspaceId: 'item' }));
            assert.equal(item.id, 'item');
        }
        await reader.close();
        const result = io.snapshot(config);
        assert.equal(result.groups.filter((g) => g.operation === 'readFile').reduce((sum, g) => sum + g.actual, 0), 40);
        assert.ok(result.storage.flushes <= 2, `unexpected transaction count: ${result.storage.flushes}`);
        assert.equal(result.storage.dropped, 0);
        assert.doesNotMatch(JSON.stringify(result), /DO_NOT_LOG_THE_TASK/);
    } finally {
        await reader.close();
        io.close();
        f.close();
    }
});
