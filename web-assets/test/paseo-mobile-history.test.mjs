import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const recipe = new URL("../recipes/paseo/", import.meta.url);
const script = "web/integrate-mobile-history.mjs";
const path = "packages/app/src/agent-stream/model.ts";
const guard = 'platform === "web" &&\n    !isMobileBreakpoint &&\n    orderedTail.length > getWebPartialVirtualizationThreshold()';
const model = `function splitOrderedTail(params: Params) {
  const { orderedTail, platform, isMobileBreakpoint } = params;
  const shouldSplitHistory =
    ${guard};
  if (!shouldSplitHistory) return { historyMounted: orderedTail };
  const mountedWindowStart = findMountedWindowStart({
    items: orderedTail,
    minMountedCount: getMountedRecentStreamItems(),
    maxMountedCount: MAX_MOUNTED_WEB_WINDOW_ITEMS,
  });
  return {
    historyVirtualized: orderedTail.slice(0, mountedWindowStart),
    historyMounted: orderedTail.slice(mountedWindowStart),
  };
}
const unrelated = !isMobileBreakpoint && flag;
`;

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "paseo-history-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const file = join(root, path);
  await mkdir(dirname(file), { recursive: true });
  const run = () => spawnSync(process.execPath, [fileURLToPath(new URL(script, recipe)), root], { encoding: "utf8" });
  return { file, run };
}

test("the recipe applies compact web history before install and runs the upstream model checks", async () => {
  const spec = JSON.parse(await readFile(new URL("recipe.json", recipe), "utf8"));
  assert.equal(spec.source_transforms.filter(s => s === script).length, 1);
  const target = spec.copies["web/mobile-history.test.ts"];
  assert.equal(target, "packages/app/src/agent-stream/mobile-history.test.ts");
  const tests = spec.commands.find(row => row.includes("test"));
  assert.ok(tests.includes("src/agent-stream/model.test.ts"));
  assert.ok(tests.includes(target.slice("packages/app/".length)));
});

test("only the compact exclusion changes, leaving native selection and tail limits intact", async t => {
  const { file, run } = await fixture(t);
  await writeFile(file, model.replaceAll("\n", "\r\n"));
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const text = await readFile(file, "utf8");
  assert.doesNotMatch(text, /(?<!\r)\n/);
  assert.equal(text.replaceAll("\r\n", "\n"), model.replace("    !isMobileBreakpoint &&\n", ""));
  assert.equal(run().status, 0);
  assert.equal(await readFile(file, "utf8"), text);
});

test("format, conjunct order, nested groups, local renames and false checks are immaterial", async t => {
  const { file, run } = await fixture(t);
  for (const variant of [
    "!isMobileBreakpoint && ('web' === platform) && orderedTail.length > limit",
    "orderedTail.length > limit && (platform === 'web' && (!isMobileBreakpoint))",
    "(platform === 'web' && orderedTail.length > limit) && isMobileBreakpoint === false",
    "feature && platform === 'web' && (!isMobileBreakpoint && orderedTail.length > limit)",
    "platform === 'web' && !params.isMobileBreakpoint && limit < orderedTail.length",
    "platform === 'web' /* keep */ && isMobileBreakpoint !== true && orderedTail.length > limit",
    "!isMobileBreakpoint && // keep\n platform === 'web' && orderedTail.length > limit",
  ]) {
    const input = model.replace(guard, variant)
      .replaceAll("splitOrderedTail", "splitTimeline")
      .replaceAll("shouldSplitHistory", "windowEnabled")
      .replaceAll("mountedWindowStart", "pivot")
      .replaceAll("orderedTail", "rows")
      .replaceAll("historyMounted:", "historyMounted /* mounted */ :")
      .replaceAll("    ", "\t");
    await writeFile(file, input);
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    const text = await readFile(file, "utf8");
    assert.doesNotMatch(text.split("const windowEnabled")[1].split(";")[0], /isMobileBreakpoint/);
    assert.ok(text.includes("rows.length") && text.includes("limit") && text.includes("platform"));
    assert.equal(text.includes("feature"), variant.includes("feature"));
    assert.equal(text.includes("keep"), variant.includes("keep"));
    assert.ok(text.endsWith("const unrelated = !isMobileBreakpoint && flag;\n"));
    assert.equal(run().status, 0);
    assert.equal(await readFile(file, "utf8"), text);
  }
});

test("an upstream fix is left byte-for-byte intact", async t => {
  const { file, run } = await fixture(t);
  const upstream = model.replace(guard, "platform === 'web' && rowsEnabled && orderedTail.length > 200");
  await writeFile(file, upstream);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(file, "utf8"), upstream);
});

test("a changed policy, missing cap, wrong scope or duplicate must not partially patch the input", async t => {
  const { file, run } = await fixture(t);
  const missing = run();
  assert.equal(missing.status, 78);
  assert.ok(missing.stderr.includes(path));
  for (const input of [
    model.replace("!isMobileBreakpoint", "isMobileBreakpoint === true"),
    model.replace("MAX_MOUNTED_WEB_WINDOW_ITEMS", "Infinity"),
    model.replace("orderedTail.slice(0, mountedWindowStart)", "[]"),
    model.replace("!isMobileBreakpoint", "(!isMobileBreakpoint || allowMotion)"),
    model.replace("!isMobileBreakpoint", "!isMobileBreakpoint && !isMobileBreakpoint"),
    model.replace("!isMobileBreakpoint", "isMobileBreakpoint"),
    model.replace("platform ===", "platform !=="),
    model.replaceAll("historyMounted:", "anotherField:"),
    model + model,
    model + "function incomplete(",
  ]) {
    await writeFile(file, input);
    const result = run();
    assert.equal(result.status, 78, input + "\n" + result.stderr);
    assert.ok(result.stderr.includes(path));
    assert.equal(await readFile(file, "utf8"), input);
  }
});
