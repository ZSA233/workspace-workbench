import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const recipe = new URL("../recipes/paseo/", import.meta.url);
const script = "web/integrate-tab-hold.mjs";
const helper = "web/tab-hold-menu.ts";

test("only the plugin tab context menu gets the hold adapter", async t => {
  const spec = JSON.parse(await readFile(new URL("recipe.json", recipe), "utf8"));
  assert.equal(spec.source_transforms.filter(name => name === script).length, 1);
  assert.equal(spec.copies[helper], "packages/app/src/screens/workspace/ww-tab-hold-menu.ts");
  const root = await mkdtemp(join(tmpdir(), "hold-menu-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const run = () => spawnSync(process.execPath, [fileURLToPath(new URL(script, recipe)), root]);
  assert.equal(run().status, 0); // Legacy row has no TabStrip.
  const dir = join(root, "packages/app/src/screens/workspace/tabs");
  await mkdir(dir, { recursive: true });
  const file = join(dir, "tab-strip.tsx");
  const source = `function TabChip() {
    const id = tab.target.kind, show = presentation.showCloseButton;
    return <ContextMenu key={tab.key}>
      <ContextMenuTrigger enabled={!isDragging}></ContextMenuTrigger>
      {renderMenu(tab, {})}
    </ContextMenu>;
  }`;
  await writeFile(file, source);
  assert.equal(run().status, 0);
  const result = await readFile(file, "utf8");
  assert.match(result, /isWeb && tab.target.kind === "plugin" && presentation.showCloseButton && !isClosingTab/);
  assert.match(result, /enabled=\{!isDragging\}/);
  for (const changed of [result, source + source, source.replace("!isDragging", "true")]) {
    await writeFile(file, changed);
    assert.equal(run().status, 78);
    assert.equal(await readFile(file, "utf8"), changed);
  }
});

test("release only opens a stationary single touch, even without a browser contextmenu", async () => {
  const source = await readFile(new URL(helper, recipe), "utf8");
  const code = ts.transpile(source, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 });
  let cleanup;
  const trigger = new EventTarget();
  const opens = [];
  const context = {
    triggerRef: { current: trigger },
    setAnchorRect: rect => assert.deepEqual(rect, { x: 20, y: 25, width: 0, height: 0 }),
    setOpen: value => opens.push(value),
  };
  const exports = {};
  Function("require", "exports", code)(name => {
    if (name === "react") return { useEffect: fn => { cleanup = fn(); } };
    assert.equal(name, "@/components/ui/context-menu");
    return { useContextMenu: () => context };
  }, exports);
  exports.TabHoldMenu();
  const finger = { identifier: 7, clientX: 20, clientY: 25, pageX: 20, pageY: 25 };
  function send(type, time, points = [finger]) {
    const event = new Event(type, { cancelable: true });
    Object.defineProperty(event, "timeStamp", { value: time });
    Object.assign(event, { touches: type === "touchend" ? [] : points, changedTouches: points });
    return trigger.dispatchEvent(event);
  }
  assert.ok(send("contextmenu", 0));
  send("touchstart", 0);
  assert.ok(send("touchend", 200));
  for (const [type, points] of [
    ["touchcancel", []], ["touchmove", [{ ...finger, clientX: 32 }]],
    ["touchstart", [finger, finger]], ["touchmove", [{ ...finger, identifier: 8 }]],
  ]) {
    send("touchstart", 0);
    send(type, 650, points);
    assert.ok(send("touchend", 900));
  }
  assert.deepEqual(opens, []);
  send("touchstart", 0);
  assert.equal(send("contextmenu", 650), false);
  assert.equal(send("touchend", 930), false);
  send("touchstart", 0);
  send("touchend", 600);
  assert.deepEqual(opens, [true, true]);
  cleanup();
  send("touchstart", 0);
  send("touchend", 900);
  assert.equal(opens.length, 2);
});
