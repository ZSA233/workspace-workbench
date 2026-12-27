import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { resolveProject } from '../server/projects.ts';
import { bindSessionEnvironment, bindSessionRuntime } from '../server/session-environment.ts';
import { sessionToolsPath, withSessionTools, withoutSessionTools } from '../server/project-command-path.ts';

function setup() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'wb-session-tools-')));
  const source = join(base, 'project'), trees = join(source, 'trees'), config = join(source, 'project.json');
  const before = process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;
  const registry = process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY = join(base, 'projects.json');
  const child = join(trees, 'created', 'repo');
  mkdirSync(child, { recursive: true });
  writeFileSync(config, JSON.stringify({ sourceRoot: source, treesRoot: trees }));
  writeFileSync(registry, JSON.stringify({ configs: [config] }));
  const project = resolveProject({ directory: child });
  const root = sessionToolsPath(config);
  const pack = { schema: 'workbench.session-tools/v1', config, source, trees, loginShells: false, files: {} as Record<string,string> };
  const save = () => writeFileSync(join(root, 'manifest.json'), JSON.stringify(pack), { mode: 0o600 });
  const add = (name: string) => {
    const content = '#!/bin/sh\nexit 0\n';
    writeFileSync(join(root, name), content, { mode: 0o700 });
    pack.files[name] = createHash('sha256').update(content).digest('hex');
  };
  const install = () => {
    mkdirSync(join(root, 'bin'), { mode: 0o700, recursive: true });
    add('bin/probe');
    save();
  };
  const clean = () => {
    if (before === undefined) delete process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;
    else process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY = before;
    rmSync(base, { recursive: true, force: true });
  };
  return { source, child, base, root, project, install, pack, save, add, clean };
}

test('root and new workspace sessions bind an explicitly installed pack once, and remove it on opt-out', async () => {
  const f = setup();
  try {
    const config = { provider: 'codex', cwd: f.source };
    const env = { EXAMPLE: 'keep' };
    assert.deepEqual((await bindSessionRuntime(f.project, config, env)).env, env);
    f.install();
    const created = await bindSessionRuntime(f.project, config, env);
    assert.equal(created.env.PATH, join(f.root, 'bin') + delimiter + process.env.PATH);
    assert.equal(created.env.ZDOTDIR, undefined);
    assert.deepEqual(await bindSessionEnvironment(f.project, f.source, created.env), created.env);
    assert.deepEqual(await withSessionTools(f.project, f.child, env, false), created.env);
    assert.deepEqual(await withSessionTools(f.project, f.base, env, false), env);
    assert.deepEqual(await withSessionTools({ ...f.project, configPath: 'unrelated' }, f.source, env, false), env);
    const custom = { PATH: '/my/tools' };
    assert.deepEqual((await bindSessionRuntime(f.project, config, custom)).env, custom);
    assert.deepEqual(withoutSessionTools({ ...created.env, PATH: '/my/tools' }), { ...custom, ...env });
    assert.deepEqual(withoutSessionTools(await withSessionTools(f.project, f.source, custom, false)), custom);
    rmSync(join(f.root, 'manifest.json'));
    assert.deepEqual(await bindSessionEnvironment(f.project, f.source, created.env), env);
  } finally { f.clean(); }
});

test('login adapters are optional, all files must be pinned and explicit shell preferences survive', async () => {
  const f = setup();
  try {
    f.install();
    f.pack.loginShells = true;
    f.save();
    const bind = (env = {}) => withSessionTools(f.project, f.source, env, false);
    assert.deepEqual(await bind(), {});
    mkdirSync(join(f.root, 'shell'));
    for (const name of ['.zshenv', '.zprofile', '.zlogin', '.zlogout', '.zshrc', 'bash-env']) f.add('shell/' + name);
    f.save();
    const env = { BASH_ENV: '/custom', ZDOTDIR: '/shell' };
    const explicit = await bind(env);
    assert.equal(explicit.BASH_ENV, env.BASH_ENV);
    assert.equal(explicit.ZDOTDIR, env.ZDOTDIR);
    assert.deepEqual(withoutSessionTools(explicit), env);
    const normal = await bind();
    assert.equal(normal.BASH_ENV, process.env.BASH_ENV === undefined ? join(f.root, 'shell/bash-env') : undefined);
    assert.equal(normal.ZDOTDIR, process.env.ZDOTDIR === undefined ? join(f.root, 'shell') : undefined);
    assert.deepEqual(withoutSessionTools(normal), {});
    writeFileSync(join(f.root, 'shell/.zshenv'), 'changed');
    assert.deepEqual(await bind(), {});
  } finally { f.clean(); }
});

test('untrusted siblings, links, shared-writable directories and a moved project are ignored', async () => {
  const f = setup();
  try {
    f.install();
    const bind = () => withSessionTools(f.project, f.source, {}, false);
    const extra = join(f.root, 'bin/extra');
    symlinkSync('/bin/sh', extra);
    assert.deepEqual(await bind(), {});
    rmSync(extra);
    chmodSync(join(f.root, 'bin'), 0o777);
    assert.deepEqual(await bind(), {});
    chmodSync(join(f.root, 'bin'), 0o700);
    f.pack.source = f.base;
    f.save();
    assert.deepEqual(await bind(), {});
  } finally { f.clean(); }
});
