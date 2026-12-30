import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const recipe = new URL("../recipes/paseo/web/", import.meta.url);
const source = await readFile(new URL("file-upload.ts", recipe), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
});
const { createUploadClient } = await import("data:text/javascript," + encodeURIComponent(outputText));
const file = { fileName: "sample.bin", mimeType: "application/octet-stream", bytes: Buffer.alloc(420 * 1024, 43) };

function fixture() {
  const sent = [], listeners = new Set(), controller = new AbortController();
  let recoveries = 0;
  const host = {
    isConnected: true,
    getLastServerInfoMessage: () => ({ serverId: "studio" }),
    ensureConnected: () => { recoveries++; },
    measureLatency: async () => 1,
    uploadFile: async entry => { sent.push(entry); return { file: { name: entry.fileName } }; },
  };
  let snapshot = { serverId: "studio", connectionStatus: "online", connectionEpoch: 1, client: host };
  const store = {
    getSnapshot(id) { assert.equal(id, "studio"); return snapshot; },
    subscribe(id, fn) {
      assert.equal(id, "studio");
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async runProbeCycleNow(id) { assert.equal(id, "studio"); recoveries++; },
  };
  function update(patch) {
    snapshot = { ...snapshot, ...patch };
    for (const notify of listeners) notify();
  }
  const client = createUploadClient(store, "studio", controller.signal, "offline");
  return { client, host, controller, sent, listeners, update, recoveries: () => recoveries };
}

test("newer upload size checks follow the live route even after the picker outlives its host", () => {
  const f = fixture();
  assert.equal(f.client.isRelayed, true);
  f.update({ client: { ...f.host, isRelayed: false } });
  assert.equal(f.client.isRelayed, false);
  f.update({ connectionStatus: "connecting" });
  assert.equal(f.client.isRelayed, true);
  f.update({ connectionStatus: "online", client: { ...f.host, isRelayed: true } });
  assert.equal(f.client.isRelayed, true);
  f.update({ client: null });
  assert.equal(f.client.isRelayed, true);
  assert.equal(f.recoveries(), 0);
  assert.deepEqual(f.sent, []);
});

test("picker returns offline, waits for a replacement and sends the original 420 KiB once", async () => {
  const f = fixture();
  f.update({ client: null, connectionStatus: "connecting" });
  const pending = f.client.uploadFile(file);
  f.update({ connectionStatus: "connecting" });
  assert.equal(f.recoveries(), 1);
  assert.equal(f.sent.length, 0);
  f.update({ client: f.host, connectionEpoch: 2, connectionStatus: "online" });
  f.update({ connectionStatus: "online" });
  assert.deepEqual(await pending, { file: { name: "sample.bin" } });
  assert.deepEqual(f.sent, [file]);
  assert.equal(f.listeners.size, 0);
});

test("retired client or prior epoch cannot authorize a write, including between files", async () => {
  const f = fixture();
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  f.host.measureLatency = () => first.promise;
  const pending = f.client.uploadFile(file);
  f.host.measureLatency = () => second.promise;
  f.update({ connectionEpoch: 2 });
  first.resolve();
  await Promise.resolve();
  assert.equal(f.sent.length, 0);
  const other = [];
  f.update({ client: { ...f.host, measureLatency: async () => 2, uploadFile: async entry => other.push(entry) } });
  second.resolve();
  await pending;
  f.update({ client: f.host, connectionEpoch: 3 });
  const next = { ...file, fileName: "another.bin" };
  await f.client.uploadFile(next);
  assert.deepEqual(other, [file]);
  assert.deepEqual(f.sent, [next]);
  assert.equal(f.listeners.size, 0);
});

test("only the liveness probe can retry, including on a seemingly open socket", async () => {
  const f = fixture();
  let pings = 0;
  f.host.measureLatency = async () => { if (++pings === 1) throw Error("no pong"); };
  await f.client.uploadFile(file);
  assert.equal(f.recoveries(), 1);
  assert.equal(pings, 2);
  assert.deepEqual(f.sent, [file]);
});

test("a lost acknowledgement is never replayed, even after a successful reconnect", async () => {
  const f = fixture();
  f.host.uploadFile = async entry => { f.sent.push(entry); throw Error("ack lost"); };
  await assert.rejects(f.client.uploadFile(file), /ack lost/);
  f.update({ connectionEpoch: 2 });
  assert.deepEqual(f.sent, [file]);
  assert.equal(f.listeners.size, 0);
  assert.equal(f.recoveries(), 0);
});

test("reject refusal, host change, missing identity and composer disposal before sending", async () => {
  for (const change of [
    f => f.update({ helloRejection: { reason: "denied" } }),
    f => f.update({ serverId: "elsewhere" }),
    f => { f.host.getLastServerInfoMessage = () => null; },
    f => { f.host.getLastServerInfoMessage = () => ({ serverId: "different" }); },
    f => f.controller.abort(),
  ]) {
    const f = fixture();
    const pending = f.client.uploadFile(file);
    change(f);
    await assert.rejects(pending, /offline/);
    assert.equal(f.sent.length, 0);
    assert.equal(f.listeners.size, 0);
    assert.equal(f.recoveries(), 0);
  }
});

test("15 second deadline releases the listener and ignores late recovery", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const f = fixture();
  f.host.isConnected = false;
  const pending = f.client.uploadFile(file);
  t.mock.timers.tick(14_999);
  assert.equal(f.listeners.size, 1);
  t.mock.timers.tick(1);
  await assert.rejects(pending, /offline/);
  f.host.isConnected = true;
  f.update({ connectionEpoch: 2 });
  assert.equal(f.sent.length, 0);
  assert.equal(f.listeners.size, 0);
  assert.equal(f.recoveries(), 1);
});

test("wire the web picker once and reject ambiguous or missing upstream paths before writing", async t => {
  const root = await mkdtemp(join(tmpdir(), "wb-upload-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "packages/app/src/composer/index.tsx");
  const run = () => spawnSync(process.execPath, [fileURLToPath(new URL("integrate-upload.mjs", recipe)), root], { encoding: "utf8" });
  const composer = `import { getHostRuntimeStore } from "@/runtime/host-runtime";
import {
  useHostRuntimeClient,
} from "@/runtime/host-runtime";
import { useFilePicker } from "@/hooks/use-file-picker";
function Composer() {
  const uploadSelectedFiles = useCallback(
    async (files: SelectedFile[]) => {
      if (files.length === 0) return;
      if (!client) { return; }
      try {
        const uploaded = await uploadFileAttachments({ client, files });
        addFiles(uploaded);
      } catch (error) { report(error); }
    },
    [addFiles, client, t],
  );
  const handlePickFile = useCallback(async () => {
    if (!client) { return; }
    try {
      const files = await pickFiles();
      if (!files) return;
      await uploadSelectedFiles(files);
    } catch (error) { report(error); }
  }, [client, pickFiles, t, uploadSelectedFiles]);
}`;
  assert.equal(run().status, 78);
  await mkdir(dirname(path), { recursive: true });
  for (const invalid of [composer + composer, composer.replace("pickFiles()", "otherPicker()")]) {
    await writeFile(path, invalid);
    assert.equal(run().status, 78);
    assert.equal(await readFile(path, "utf8"), invalid);
  }
  const compact = composer
    .replace('import {\n  useHostRuntimeClient,\n}', 'import { useHostRuntimeIsConnected, useHostRuntimeClient }')
    .replace('[addFiles, client, t]', '[t, targetKey, client, addFiles,]')
    .replace('if (files.length === 0)', 'if( files.length===0 )')
    .replace('client, files', 'files, /* original host */ client')
    .replace('if (!files) return;', 'if (!files) { return; }')
    .replace('const files = await pickFiles();', 'const files=await pickFiles( );');
  await writeFile(path, compact);
  const current = run();
  assert.equal(current.status, 0, current.stderr);
  const modern = await readFile(path, "utf8");
  assert.match(modern, /useHostRuntimeClient, useHostRuntimeStore/);
  assert.match(modern, /files, \/\* original host \*\/ client: uploadClient/);
  assert.match(modern, /\[t, targetKey, client, addFiles, uploadRuntime, uploadScope,\]/);
  await writeFile(path, composer.replaceAll("\n", "\r\n"));
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const transformed = await readFile(path, "utf8");
  assert.match(transformed, /const uploadClient = isWeb\s+\? createUploadClient\([^)]+\)\)\s+: client;/);
  assert.match(transformed, /if \(!isWeb && !client\)/);
  assert.match(transformed, /uploadFileAttachments\(\{ client: uploadClient, files \}\)/);
  assert.match(transformed, /if \(!signal.aborted\) addFiles\(uploaded\)/);
  assert.match(transformed, /return \(\) => controller.abort\(\)/);
  assert.doesNotMatch(transformed, /(?<!\r)\n/);
  assert.equal(run().status, 78);
  assert.equal(await readFile(path, "utf8"), transformed);
});
