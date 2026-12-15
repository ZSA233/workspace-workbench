import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const versionTools: any = await import(new URL("../../scripts/version.mjs", import.meta.url).href);
const { bumpedVersion, checkMetadata, setVersion } = versionTools;

test("Node release metadata checker validates and updates the coordinated plugin version", async () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-version-"));
  try {
    const plugin = join(root, "paseo-plugin");
    const sourcePlugin = resolve(import.meta.dirname, "..");
    const version = readFileSync(resolve(import.meta.dirname, "../../VERSION"), "utf8");
    // Copy only metadata; the test never edits the repository checkout.
    mkdirSync(join(plugin, "server"), { recursive: true });
    copyFileSync(join(sourcePlugin, "server/release-version.ts"), join(plugin, "server/release-version.ts"));
    copyFileSync(join(sourcePlugin, "package.json"), join(plugin, "package.json"));
    copyFileSync(join(sourcePlugin, "package-lock.json"), join(plugin, "package-lock.json"));
    writeFileSync(join(root, "VERSION"), version);
    assert.deepEqual(await checkMetadata(root), []);
    assert.equal(bumpedVersion("0.1.3", "patch"), "0.1.4");
    assert.equal(bumpedVersion("0.1.3", "minor"), "0.2.0");
    assert.equal(bumpedVersion("0.1.3", "major"), "1.0.0");
    await setVersion(root, "0.1.4");
    assert.deepEqual(await checkMetadata(root), []);
    assert.equal(JSON.parse(readFileSync(join(plugin, "package.json"), "utf8")).version, "0.1.4");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import { currentInstall } from '../server/current-install.ts';
import { registerUsage } from '../server/usage/service.ts';
import { existsSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import type { PluginServerContext } from '@getpaseo/plugin/server';

test('managed update waits for host checkout switch and starts usage without a reload', async () => {
  const home = mkdtempSync(join(tmpdir(), 'usage-upgrade-'));
  const before = process.env.PASEO_HOME;
  const isolation = process.env.WORKBENCH_TEST_HOST_DROP;
  process.env.PASEO_HOME = home;
  process.env.WORKBENCH_TEST_HOST_DROP = '1';
  let root = home;
  const db = join(home, 'workbench', 'usage.sqlite');
  writeFileSync(join(home, 'package.json'), JSON.stringify({name:'workspace-workbench-paseo',version:'0.49.0'}));
  const server = { handle() {}, on: () => () => {} } as unknown as PluginServerContext;
  const close = registerUsage(server, () => currentInstall(root));
  try {
    assert.equal(currentInstall(root), null);
    assert.equal(existsSync(db), false);
    root = resolve(import.meta.dirname, '..');
    assert.equal(currentInstall(root), root);
    const deadline = Date.now() + 10000;
    while (!existsSync(db) && Date.now() < deadline) await pause(50);
    assert.ok(existsSync(db));
  } finally {
    await close();
    if (before === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = before;
    if (isolation === undefined) delete process.env.WORKBENCH_TEST_HOST_DROP; else process.env.WORKBENCH_TEST_HOST_DROP = isolation;
    rmSync(home, {recursive:true,force:true});
  }
});
