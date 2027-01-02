// Supply read-only upstream file subsets outside the repository. Only temporary
// copies of the seven relevant files are passed to the production recipe.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const fixtures = process.env.WW_TAB_FIXTURES;
const recipe = new URL("../recipes/paseo/", import.meta.url);
const spec = JSON.parse(await readFile(new URL("recipe.json", recipe), "utf8"));
const steps = spec.source_transforms.filter(s => /integrate-(touch-close|tab-reveal|tab-hold)\.mjs$/.test(s));
const strip = "screens/workspace/tabs/tab-strip.tsx";
const helper = "screens/workspace/ww-tab-hold-menu.ts";
const menu = "components/ui/context-menu.tsx";
const controller = "dnd/internal/driver/controllers.ts";
const pointer = "dnd/internal/driver/pointer-driver.web.tsx";
const paths = [strip, "screens/workspace/workspace-tab-layout.ts", "screens/workspace/workspace-tabs-scroll.web.ts",
  "hooks/hover-reveal.ts", menu, controller, pointer];

async function fixture(t, version) {
  const root = await mkdtemp(join(tmpdir(), "tab-source-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const src = join(root, "packages/app/src");
  const copy = async (from, path) => {
    await mkdir(dirname(join(src, path)), { recursive: true });
    await copyFile(join(fixtures, from, "packages/app/src", path), join(src, path));
  };
  for (const path of paths) {
    if (version === "0.22.4" && [strip, controller, pointer].includes(path)) continue;
    await copy(version, path);
  }
  const run = step => {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL(step, recipe)), root], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const snapshot = () => Promise.all([...paths, helper].map(path => readFile(join(src, path), "utf8")
    .catch(error => { if (error.code !== "ENOENT") throw error; return null; })));
  return { copy, run, snapshot };
}

for (const version of ["0.22.4", "0.23.0", "0.23.1", "0.23.2", "0.23.3", "tip"]) {
  test("optional tab recipe on " + version, { skip: !fixtures && "set WW_TAB_FIXTURES" }, async t => {
    assert.equal(steps.length, 3);
    const { run, snapshot } = await fixture(t, version);
    const before = await snapshot();
    const results = steps.map(run);
    t.diagnostic(results.join(" | "));
    const after = await snapshot();
    if (version === "0.22.4") assert.deepEqual(after, before);
    else if (version === "tip") {
      assert.match(results[2], /skip: upstream touch hold ownership/);
      assert.doesNotMatch(after[0], /TabHoldMenu/);
      assert.equal(after.at(-1), null);
    } else {
      for (const result of results) assert.match(result, /applied/);
      assert.match(after[0], /touchClose/);
      assert.match(after[0], /<TabHoldMenu/);
      assert.match(after[2], /observer.disconnect/);
      assert.equal(after.at(-1), await readFile(new URL("web/tab-hold-menu.ts", recipe), "utf8"));
    }
    for (const result of steps.map(run)) assert.match(result, /skip:/);
    assert.deepEqual(await snapshot(), after);
  });
}

test("an upstream fix in any touch layer supersedes the old TabChip", { skip: !fixtures && "set WW_TAB_FIXTURES" }, async t => {
  for (const layer of [menu, controller, pointer]) {
    const { copy, run, snapshot } = await fixture(t, "0.23.2");
    await copy("tip", layer);
    const before = await snapshot();
    assert.match(run(steps[2]), /skip:/);
    assert.deepEqual(await snapshot(), before);
  }
});
