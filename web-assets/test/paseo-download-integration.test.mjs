import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { integrateDownloadHandoff, UnsupportedDownloadFlow } from "../recipes/paseo/web/integrate-download.mjs";

const downloadStore = `// upstream header
import { create } from 'zustand';
interface Download { status: 'downloading' | 'complete' | 'error' }
const store = create((set, state) => ({
  startDownload: async ({ serverId: host, requestFileDownloadToken: issue, fileName, path }) => {
    const key = newId();
    try {
      const response = await issue(path);
      if (!response.token) throw new Error('Missing token');
      const selectedName = response.fileName
        ?? fileName;
      // Transport may move when upstream reorders its declarations.
      const target = resolveDaemonDownloadTarget();
      await existingDownload(target, selectedName);
      state().completeDownload(key);
    } catch (error) {
      showError(error);
    }
  },
}));`;

async function fixture(t, store = downloadStore) {
  const directory = await mkdtemp(join(tmpdir(), "paseo-download-recipe-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const app = join(directory, "packages/app/src");
  const path = join(app, "stores/download-store.ts");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, store);
  return { directory, app, path, read: () => readFile(path, "utf8") };
}

test("only the store is needed, with renamed bindings, moved imports and no UI or locales", async (t) => {
  const project = await fixture(t, downloadStore.replaceAll("\n", "\r\n"));
  await integrateDownloadHandoff(project.directory);
  const store = await project.read();
  assert.match(store, /^\/\/ upstream header\r\nimport \{ tryAccessDownload \}/);
  assert.match(store, /Missing token[\s\S]*tryAccessDownload\(\{[\s\S]*serverId: host,[\s\S]*token: response\.token,[\s\S]*filename: selectedName,[\s\S]*state\(\)\.dismissDownload\(key\);\s*return;\s*\}\s*const target/);
  assert.ok(store.includes("status: 'downloading' | 'complete' | 'error'"));
  assert.doesNotMatch(store, /(?<!\r)\n/);
  await assert.rejects(integrateDownloadHandoff(project.directory), /already installed/);
  assert.equal(await project.read(), store);
});

test("changing or replacing all upstream download UI is irrelevant", async (t) => {
  const project = await fixture(t);
  const files = ["components/download-toast.tsx", "i18n/resources/en.ts", "i18n/resources/zh-CN.ts"];
  for (const file of files) {
    await mkdir(dirname(join(project.app, file)), { recursive: true });
    await writeFile(join(project.app, file), "opaque upstream content");
  }
  await integrateDownloadHandoff(project.directory);
  for (const file of files) assert.equal(await readFile(join(project.app, file), "utf8"), "opaque upstream content");
  assert.equal((await project.read()).match(/await tryAccessDownload/g).length, 1);
});

test("missing, conditional or ambiguous ownership or token checks fail before any write", async (t) => {
  for (const source of [
    downloadStore.replace("!response.token", "response.error"),
    downloadStore.replace("!response.token", "!response.token && optional"),
    downloadStore.replace("const target", "const second = resolveDaemonDownloadTarget(); const target"),
    downloadStore.replace("state().completeDownload(key);", ""),
    downloadStore.replace("state().completeDownload(key);", "state().completeDownload(key); state().completeDownload(other);"),
  ]) {
    const project = await fixture(t, source);
    await assert.rejects(integrateDownloadHandoff(project.directory), UnsupportedDownloadFlow);
    assert.equal(await project.read(), source);
  }
});

test("the CLI classifies only deterministic upstream structure errors as incompatible", async (t) => {
  const project = await fixture(t, "export const renamed = {};");
  const script = fileURLToPath(new URL("../recipes/paseo/web/integrate-download.mjs", import.meta.url));
  const run = () => spawnSync(process.execPath, [script, project.directory], { encoding: "utf8" });
  assert.equal(run().status, 78);
  await rm(project.path);
  assert.equal(run().status, 78);
  await mkdir(project.path);
  assert.equal(run().status, 1); // transient filesystem error, must not poison later attempts
  await rm(project.path, { recursive: true });
  await writeFile(project.path, downloadStore);
  assert.equal(run().status, 0);
});
