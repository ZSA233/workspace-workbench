import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  assert.equal(spec.copies[helper], undefined);
  const root = await mkdtemp(join(tmpdir(), "hold-menu-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const run = () => spawnSync(process.execPath, [fileURLToPath(new URL(script, recipe)), root]);
  assert.equal(run().status, 0); // Legacy row has no TabStrip.
  const dir = join(root, "packages/app/src/screens/workspace/tabs");
  await mkdir(dir, { recursive: true });
  const file = join(dir, "tab-strip.tsx");
  const base = join(root, "packages/app/src");
  const target = join(dir, "../ww-tab-hold-menu.ts");
  const ui = join(base, "components/ui/context-menu.tsx");
  const controller = join(base, "dnd/internal/driver/controllers.ts");
  const pointer = join(base, "dnd/internal/driver/pointer-driver.web.tsx");
  await mkdir(join(base, "components/ui"), { recursive: true });
  await mkdir(join(base, "dnd/internal/driver"), { recursive: true });
  const menu = `export function useContextMenu() { return useMenuContext("menu"); }
    function ContextMenuTrigger() {
      const handleLongPress = isWeb ? propsOnLongPress : handleNativeLongPress;
      assignRef(ctx.triggerRef,node); ctx.setAnchorRect(rect); ctx.setOpen(true);
      return <Button onLongPress={handleLongPress}/>;
    }`;
  const drag = `export const WEB_TOUCH_HOLD_MS = 180, WEB_TOUCH_SLOP_PX = 6;
    function createWebPointerController() {
      phase = "active"; cleanups.push(host.capturePointer(pid), host.suspendSurfaces());
      timer.start(() => { if (phase === "pending" && pid === downId) arm(last.x, last.y); }, WEB_TOUCH_HOLD_MS);
    }`;
  const web = 'import { createWebPointerController } from "./controllers"; function PointerDriverHost() { const ctrl = createWebPointerController(); el.setPointerCapture(pid); ctrl.onPointerDown(toSample(e), false); }';
  await writeFile(ui, menu);
  await writeFile(controller, drag);
  await writeFile(pointer, web);
  const source = `import { isWeb } from "@/constants/platform";
  import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
  function TabChip({isClosingTab}) {
    const cursor = isWeb && isDragging;
    const id = tab.target.kind, show = presentation.showCloseButton;
    return <ContextMenu key={tab.key}>
      <ContextMenuTrigger enabled={!isDragging}></ContextMenuTrigger>
      {renderMenu(tab, {})}
    </ContextMenu>;
  }`;
  await writeFile(file, source);
  for (const [path, prior, changed] of [
    [ui, menu, menu.replace("isWeb ? propsOnLongPress", "isWeb ? openMenu")],
    [ui, menu, menu + "const touchHolds = useTouchHolds();"],
    [controller, drag, drag + "const HELD_ITEM_DRAG_PX = 10;"],
    [controller, drag, drag.replace("arm(last.x, last.y)", "waitForMovement()")],
    [pointer, web, web.replace("ctrl.onPointerDown", "other.onPointerDown")],
    [pointer, web, web.replace("./controllers", "./new-controllers")],
    [controller, drag, drag.replace("180", "750")],
    [ui, menu, menu.replace("export function", "function")],
    [ui, menu, null],
  ]) {
    if (changed) await writeFile(path, changed);
    else await rm(path);
    const skipped = run();
    assert.equal(skipped.status, 0);
    assert.match(skipped.stdout.toString(), /skip:/);
    assert.equal(await readFile(file, "utf8"), source);
    await assert.rejects(access(target), { code: "ENOENT" });
    await writeFile(path, prior);
  }
  await writeFile(target, "owned");
  assert.match(run().stdout.toString(), /skip: helper destination/);
  assert.equal(await readFile(target, "utf8"), "owned");
  assert.equal(await readFile(file, "utf8"), source);
  await rm(target);
  assert.equal(run().status, 0);
  assert.equal(await readFile(target, "utf8"), await readFile(new URL(helper, recipe), "utf8"));
  const result = await readFile(file, "utf8");
  assert.match(result, /isWeb && tab.target.kind === "plugin" && presentation.showCloseButton && !isClosingTab/);
  assert.match(result, /enabled=\{!isDragging\}/);
  for (const changed of [result, source + source, source.replace("!isDragging", "true")]) {
    await writeFile(file, changed);
    const skipped = run();
    assert.equal(skipped.status, 0);
    assert.match(skipped.stdout.toString(), /skip:/);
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
