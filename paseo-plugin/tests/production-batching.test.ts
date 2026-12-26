import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Git } from '../server/backend/git.ts';
import { inspectRepository } from '../server/backend/production-coverage.ts';

class CountGit extends Git {
  commands: string[][] = [];
  override run(...args: Parameters<Git['run']>) {
    this.commands.push(args[0]);
    return super.run(...args);
  }
  calls(command: string) {
    return this.commands.filter(([cmd]) => cmd === command);
  }
}

function fixture(ctx: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'production-batch-')));
  ctx.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'example@invalid.local');
  mkdirSync(join(root, 'nested'));
  const write = (path: string, text: string) => writeFileSync(join(root, path), text);
  const commit = () => {
    git('add', '.');
    git('commit', '-qm', 'step');
    return git('rev-parse', 'HEAD');
  };
  const read = new CountGit(root, 10_000);
  const inspect = (baseSha: string) =>
    inspectRepository(read, { repositoryId: 'r', repoPath: '.', baseSha, committedOnly: true });
  return { root, read, git, write, commit, inspect };
}

test('an unpublished change set needs a bounded tree read for literal paths and preserves mixed edit/delete outcomes', async (ctx) => {
  const { root, read, git, write, commit, inspect } = fixture(ctx);
  const paths = [
    '-flag',
    'nested/odd\tname',
    'nested/line\nnext',
    ':(glob)*',
    '[wild]',
    'nested/中文',
    ...Array.from({ length: 126 }, (_, index) => 'nested/other ' + index),
  ];
  for (const path of paths) write(path, 'old\n');
  write('deleted', 'old\n');
  const base = commit();
  for (const path of paths) write(path, 'new\n');
  write('created', 'new\n');
  git('rm', 'deleted');
  symlinkSync('created', join(root, 'link'));
  commit();
  git('update-ref', 'refs/remotes/origin/main', base);
  const result = await inspect(base);
  assert.equal(result.coverage.pending, paths.length + 3);
  assert.equal(result.coverage.covered, 0);
  assert.equal(result.coverage.uncertain, 0);
  assert.equal(result.coverage.committedState, 'pending');
  assert.ok(read.calls('ls-tree').length <= 2, `launched ${read.calls('ls-tree').length} ls-tree commands`);
  assert.equal(read.calls('status').length, 0);
  assert.equal(git('status', '--porcelain'), '');
});

test('squashed files with later edits keep text evidence without a size lookup per file', async (ctx) => {
  const { read, git, write, commit, inspect } = fixture(ctx);
  for (let i = 0; i < 12; i++) write('nested/f' + i, 'old ' + i + '\n');
  const base = commit();
  for (let i = 0; i < 12; i++) write('nested/f' + i, 'new ' + i + '\n');
  commit();
  git('checkout', '-qb', 'release', base);
  for (let i = 0; i < 12; i++) write('nested/f' + i, 'new ' + i + '\nextra\n');
  git('update-ref', 'refs/remotes/origin/main', commit());
  git('checkout', '-q', 'main');
  const result = await inspect(base);
  assert.equal(result.coverage.committedState, 'deployed');
  assert.equal(result.coverage.covered, 12);
  assert.equal(result.coverage.publication?.basis, 'equivalent-patch');
  assert.equal(read.calls('diff').filter((args) => args.includes('--unified=3')).length, 1);
  assert.ok(read.calls('ls-tree').length <= 2);
  assert.deepEqual(
    read.calls('cat-file').map((args) => args[1]),
    ['--batch-check', '--batch'],
  );
});

test('long first-parent histories respect stdin and one aggregate output budget', async (ctx) => {
  const { changedPaths } = await import('../server/backend/production-tree.ts');
  const { read, write, commit } = fixture(ctx);
  write('before', 'old');
  commit();
  write('before', 'first');
  const first = commit();
  write('last', 'last');
  const last = commit();
  const changes = await changedPaths(read, [...Array(1999).fill(first), last]);
  assert.deepEqual([...changes.paths], ['before', 'last']);
  assert.equal(changes.complete, true);
  assert.equal(read.calls('diff-tree').length, 2);
  const limits: number[] = [];
  const mock = ctx.mock.method(
    read,
    'run',
    async (_cmd: string[], _check: boolean, output: { maxBytes: number; input: string }) => {
      assert.ok(Buffer.byteLength(output.input) <= 64 * 1024);
      limits.push(output.maxBytes);
      return {
        stdout: limits.length === 1 ? 'ok\0' : 'incomplete',
        bytes: 3,
        truncated: limits.length === 2,
        stderr: '',
        code: 0,
      };
    },
  );
  const incomplete = await changedPaths(read, Array(2000).fill('a'.repeat(64)));
  assert.deepEqual([...incomplete.paths], ['ok']);
  assert.equal(incomplete.complete, false);
  assert.deepEqual(limits, [512 * 1024, 512 * 1024 - 3]);
  mock.mock.restore();
});

test('tree probes distinguish replacement directories and never accept truncated or conflicting Git answers', async (ctx) => {
  const { productionTree, comparisonSizes } = await import('../server/backend/production-tree.ts');
  const { read, write, commit } = fixture(ctx);
  write('nested/path', 'data');
  write('nested/other', 'not requested');
  const sha = commit();
  const tree = await productionTree(read, sha, ['nested', 'nested/path', 'nested/path']);
  assert.equal(tree.get('nested')!.type, 'tree');
  assert.equal(tree.get('nested/path')!.mode, '100644');
  assert.equal(tree.size, 2);
  const mock = ctx.mock.method(read, 'run', async () => ({
    stdout: 'not a full tree row',
    bytes: 19,
    truncated: true,
    stderr: '',
    code: 0,
  }));
  await assert.rejects(productionTree(read, sha, ['nested/path']), /coverage_tree_incomplete/);
  mock.mock.mockImplementation(async () => ({
    stdout: `100644 blob ${'a'.repeat(40)}\tunrequested\0`,
    bytes: 68,
    truncated: false,
    stderr: '',
    code: 0,
  }));
  await assert.rejects(productionTree(read, sha, ['nested/path']), /coverage_tree_invalid/);
  mock.mock.mockImplementation(async () => ({
    stdout: `${'b'.repeat(40)} blob 1\n${'a'.repeat(40)} blob 2\n`,
    bytes: 96,
    truncated: false,
    stderr: '',
    code: 0,
  }));
  await assert.rejects(
    comparisonSizes(
      read,
      [
        {
          path: 'nested/path',
          mode: '100644',
          oldMode: '100644',
          before: 'a'.repeat(40),
          after: 'c'.repeat(40),
        },
      ],
      tree,
    ),
    /coverage_blob_invalid/,
  );
  mock.mock.restore();
});

test('content windows split by bytes, preserve adjacent binary and Unicode blobs and verify every frame', async (ctx) => {
  const { comparisonContent, maxEvidenceBytes } = await import('../server/backend/production-tree.ts');
  const { root, read, git, commit } = fixture(ctx);
  const values = [
    Buffer.from([0xff, 0, 10, 0x81]),
    Buffer.from('中文\n行二 🚀\n'),
    Buffer.alloc(0),
    ...Array.from({ length: 5 }, (_, i) => Buffer.alloc(maxEvidenceBytes, 65 + i)),
  ];
  for (const [index, value] of values.entries()) writeFileSync(join(root, 'b' + index), value);
  const sha = commit();
  const ids = values.map((_, i) => git('rev-parse', sha + ':b' + i));
  const sizes = new Map(values.map((bytes, i) => [ids[i], bytes.length]));
  const checks = ids.map((productionOid, i) => ({
    productionOid,
    change: { path: 'b' + i, before: '', after: ids[1], mode: '100644', oldMode: '100644' },
  }));
  let n = 0;
  for await (const row of comparisonContent(read, checks, sizes, true)) {
    assert.equal(row.production, values[n++].toString());
    assert.equal(row.committed, values[1].toString());
  }
  assert.equal(n, checks.length);
  assert.equal(read.calls('cat-file').length, 2);
  for (const stdout of [ids[1] + ' blob 4\n1234\n', ids[0] + ' blob 4\n123', ids[0] + ' blob 4\n1234\nextra']) {
    const mock = ctx.mock.method(read, 'run', async () => ({
      stdout,
      bytes: stdout.length,
      code: 0,
      stderr: '',
      truncated: false,
    }));
    await assert.rejects(comparisonContent(read, [checks[0]], sizes, false).next(), /coverage_blob/);
    mock.mock.restore();
  }
  sizes.set(ids[0], maxEvidenceBytes + 1);
  await assert.rejects(comparisonContent(read, [checks[0]], sizes, false).next(), /coverage_blob/);
});

test('directory replacements retain only requested first-parent paths and cannot double count children', async (ctx) => {
  const { netChanges } = await import('../server/backend/production-tree.ts');
  const { root, read, git, write, commit } = fixture(ctx);
  write('entry', 'original');
  const base = commit();
  git('rm', 'entry');
  mkdirSync(join(root, 'entry'));
  write('entry/retained', 'selected');
  write('entry/other', 'incoming only');
  const head = commit();
  const net = await netChanges(read, base, head, new Set(['entry', 'entry/retained']));
  assert.equal(net.complete, true);
  assert.deepEqual(
    net.changes.map((c) => c.path),
    ['entry', 'entry/retained'],
  );
});

test('an uninspected tail cannot prove deployment after a later production change, but an identical tree can', async (ctx) => {
  const { git, write, commit, inspect } = fixture(ctx);
  write('base', 'base');
  const base = commit();
  for (let i = 0; i < 205; i++) write('nested/f' + String(i).padStart(3, '0'), 'new\n');
  const head = commit();
  git('checkout', '-qb', 'release');
  git('rm', 'nested/f204');
  git('update-ref', 'refs/remotes/origin/main', commit());
  git('checkout', '-q', 'main');
  const partial = await inspect(base);
  assert.equal(partial.coverage.committedState, 'unknown');
  assert.equal(partial.coverage.coverageComplete, false);
  git('update-ref', 'refs/remotes/origin/main', head);
  const identical = await inspect(base);
  assert.equal(identical.coverage.committedState, 'deployed');
  assert.equal(identical.coverage.publication?.basis, 'identical-tree');
});

test('integrated files use bounded patch windows for both sides and distinguish reversals from later edits', async (ctx) => {
  const { read, git, write, commit, inspect } = fixture(ctx);
  const paths = Array.from({ length: 35 }, (_, i) => 'nested/file ' + i);
  for (const [i, path] of paths.entries()) write(path, 'old ' + i + '\n');
  const base = commit();
  for (const [i, path] of paths.entries()) write(path, 'new ' + i + '\n');
  const head = commit();
  git('checkout', '-qb', 'release', head);
  for (const [i, path] of paths.entries()) write(path, 'new ' + i + '\n+ more\ndiff --git a/foo b/foo\n');
  git('update-ref', 'refs/remotes/origin/main', commit());
  git('checkout', '-q', 'main');
  const result = await inspect(base);
  assert.equal(result.coverage.committedState, 'deployed');
  assert.equal(result.coverage.publication?.basis, 'integrated');
  const patches = read.calls('diff').filter((args) => args.includes('--unified=0'));
  assert.ok(patches.length <= 6, 'started ' + patches.length + ' diff processes');
  git('checkout', '-q', 'release');
  write(paths[20], 'new 20\nold 20\n');
  git('update-ref', 'refs/remotes/origin/main', commit());
  git('checkout', '-q', 'main');
  const reverted = await inspect(base);
  assert.notEqual(reverted.coverage.committedState, 'deployed');
});

test('a truncated batch or mismatched blob identity falls back to each pinned file independently', async (ctx) => {
  const { read, git, write, commit, inspect } = fixture(ctx);
  const paths = ['a.txt', 'b.txt', 'nested/奇妙名\n.txt'];
  for (const path of paths) write(path, 'old\n');
  const base = commit();
  for (const path of paths) write(path, 'new\n');
  commit();
  git('checkout', '-qb', 'release', base);
  for (const path of paths) write(path, 'new\nmore\n');
  git('update-ref', 'refs/remotes/origin/main', commit());
  git('checkout', '-q', 'main');
  const run = read.run.bind(read);
  let bad = 0;
  ctx.mock.method(read, 'run', async (...args: Parameters<Git['run']>) => {
    const result = await run(...args);
    if (!args[0].includes('--full-index')) return result;
    bad++;
    if (bad === 1) return { ...result, truncated: true };
    return { ...result, stdout: result.stdout.replace(/^index [a-f0-9]+/m, 'index ' + 'f'.repeat(40)) };
  });
  for (let i = 0; i < 2; i++) {
    read.commands.length = 0;
    const result = await inspect(base);
    assert.equal(result.coverage.committedState, 'deployed');
    assert.equal(result.coverage.covered, 3);
    assert.equal(
      read.calls('diff').filter((args) => args.includes('--unified=3') && !args.includes('--full-index')).length,
      3,
    );
  }
  assert.equal(bad, 2);
});
