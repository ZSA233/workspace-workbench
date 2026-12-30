import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";

const recipe = new URL("../recipes/paseo/", import.meta.url);
const script = "web/integrate-timeline-page.mjs";
const target = "packages/app/src/timeline/fetch-agent-timeline-once.ts";
const call = "connection.fetchAgentTimeline( /* id */ id, options, )";
const reader = `export function fetchAgentTimelineOnce(connection, id, options, policy?) {
  const key = JSON.stringify([id, options]);
  const active = pending.get(key);
  if (active && !policy?.fresh) return active;
  const read = ${call};
  pending.set(key, read);
  return read;
}
`;
async function setup(t) {
  const home = await mkdtemp(join(tmpdir(), "ww-timeline-"));
  t.after(() => rm(home, {recursive: true, force: true}));
  const file = join(home, target);
  await mkdir(dirname(file), {recursive: true});
  const run = () => spawnSync(process.execPath, [fileURLToPath(new URL(script, recipe)), home], {encoding: "utf8"});
  return {file, run};
}

test("the web recipe verifies the upstream sharing path and exercises the adapted reader", async () => {
  const config = JSON.parse(await readFile(new URL("recipe.json", recipe), "utf8"));
  assert.equal(config.source_transforms.filter(s => s === script).length, 1);
  const tests = config.commands.find(args => args.includes("test"));
  assert.ok(tests.includes("src/timeline/fetch-agent-timeline-once.test.ts"));
  assert.ok(tests.includes("src/timeline/ww-timeline-page.test.ts"));
  assert.equal(config.copies["web/timeline-page.ts"], "packages/app/src/timeline/ww-timeline-page.ts");
});

test("replace only the raw RPC, retaining both versions of the in-flight policy", async t => {
  const {file, run} = await setup(t);
  for (const input of [reader, reader.replace(" && !policy?.fresh", "").replaceAll("\n", "\r\n")]) {
    await writeFile(file, input);
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    const output = await readFile(file, "utf8");
    assert.equal(output, 'import { readBoundedTimelinePage } from "./ww-timeline-page";' +
      (input.includes("\r\n") ? "\r\n" : "\n") +
      input.replace(call, "readBoundedTimelinePage( /* id */ connection, id, options, )"));
    assert.equal(run().status, 0);
    assert.equal(await readFile(file, "utf8"), output);
  }
});

test("stop before writing on ambiguous or unknown read semantics", async t => {
  const {file, run} = await setup(t);
  assert.equal(run().status, 78);
  for (const input of [
    reader + reader, reader.replace(call, "other(id, options)"),
    reader.replace(call, "connection.fetchAgentTimeline(...args)"),
    reader.replace(call, "connection?.fetchAgentTimeline(id, options)"),
    "const readBoundedTimelinePage = existing;\n" + reader,
    reader + "function incomplete(",
  ]) {
    await writeFile(file, input);
    const result = run();
    assert.equal(result.status, 78, result.stderr);
    assert.ok(result.stderr.includes(target));
    assert.equal(await readFile(file, "utf8"), input);
  }
});

test("keep upstream manual pagination and reject an incomplete legacy controller", async t => {
  const root = await mkdtemp(join(tmpdir(), "ww-fill-"));
  t.after(() => rm(root, {recursive: true, force: true}));
  const stream = join(root, "packages/app/src/agent-stream");
  await mkdir(stream, {recursive: true});
  const web = join(stream, "strategy-web.tsx");
  const controller = join(stream, "history-start-pagination.ts");
  const cli = fileURLToPath(new URL("web/integrate-history-fill.mjs", recipe));
  const run = () => spawnSync(process.execPath, [cli, root], {encoding: "utf8"});
  const modern = "const onClick = () => pager.loadManual();";
  await writeFile(web, modern);
  assert.equal(run().status, 0);
  assert.equal(await readFile(web, "utf8"), modern);
  const legacy = "const slot = <button>{t('paneFind.retry')}</button>;";
  const partial = "export function createHistoryStartPagination() { return {}; }";
  await writeFile(web, legacy);
  await writeFile(controller, partial);
  assert.equal(run().status, 78);
  assert.equal(await readFile(web, "utf8"), legacy);
  assert.equal(await readFile(controller, "utf8"), partial);
});
