import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { resolveProject } from '../server/projects.ts';
import { CommunicationsPackages } from '../server/workspace-skills/communications-packages.ts';

test('Communications installs one owned version at the non-Git area root and retires it without deleting edits', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wb-communications-packages-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const settings = join(root, '.workspace-workbench');
  const repo = join(root, 'repo');
  mkdirSync(settings);
  mkdirSync(repo);
  const config = join(settings, 'project.json');
  writeFileSync(config, JSON.stringify({ sourceRoot: '..', stateRoot: 'state', workspaceRoot: '..' }));
  const route = resolveProject({ projectConfig: config });
  const packages = new CommunicationsPackages(route, 'trusted-connection');
  const definition = { id: 'docs:shared', name: 'Documents', version: '1.0', instructions: 'Use documents.read.' };
  const first = packages.install(definition);
  const packageRoot = packages.location(definition.id);
  assert.equal(packageRoot, join(root, '.agents', 'skills', first.packageId));
  assert.equal(existsSync(join(repo, '.agents')), false);
  assert.equal(packages.ready(definition.id, '1.0')?.revision, first.revision);
  assert.match(readFileSync(join(packageRoot, 'SKILL.md'), 'utf8'), /documents\.read/);
  assert.ok(existsSync(join(packageRoot, 'scripts', 'call.mjs')));

  const second = packages.install({ ...definition, version: '2.0', instructions: 'Use documents.append.' });
  assert.equal(second.packageId, first.packageId);
  assert.equal(packages.ready(definition.id, '1.0'), undefined);
  assert.equal(packages.ready(definition.id, '2.0')?.revision, second.revision);
  assert.doesNotMatch(readFileSync(join(packageRoot, 'SKILL.md'), 'utf8'), /documents\.read/);
  const other = new CommunicationsPackages(route, 'other-connection');
  assert.notEqual(other.packageId(definition.id), second.packageId);
  assert.equal(other.ready(definition.id, '2.0'), undefined);

  const instructions = join(packageRoot, 'SKILL.md');
  writeFileSync(instructions, 'User edits');
  assert.throws(() => packages.install({ ...definition, version: '3.0' }), /skill_user_file_conflict/);
  packages.disable(definition.id);
  assert.equal(packages.ready(definition.id, '2.0'), undefined);
  assert.equal(readFileSync(instructions, 'utf8'), 'User edits');
  assert.equal(existsSync(join(packageRoot, 'scripts', 'call.mjs')), false);
});
