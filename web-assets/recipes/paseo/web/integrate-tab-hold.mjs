import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";
import { find, named } from "./source-tree.mjs";
import { compact, optionalTab, stripPath } from "./optional-tab.mjs";

const { load, skip, root } = optionalTab("hold");
const { fn, requireImport, file, source, one, insert, finish } = await load(stripPath);
const chip = fn("TabChip");
if (source.includes("TabHoldMenu")) skip("tab hold already installed or name occupied");

// Upstream #15860 retains enabled={!isDragging}. Check the actual menu and
// drag protocol, including backports where only one layer has changed.
const ui = await load("components/ui/context-menu.tsx");
const driver = await load("dnd/internal/driver/controllers.ts");
const pointer = await load("dnd/internal/driver/pointer-driver.web.tsx");
for (const { tree } of [ui, driver, pointer]) {
  const official = find(tree, n => ts.isIdentifier(n) &&
    ["TouchHoldContext", "touchHolds", "useTouchHolds", "HELD_ITEM_DRAG_PX"].includes(n.text));
  if (official.length) skip("upstream touch hold ownership (#15860): " + official[0].text);
}
requireImport("@/constants/platform", "isWeb");
requireImport("@/components/ui/context-menu", "ContextMenuTrigger");
requireImport("@/components/ui/context-menu", "ContextMenu");
pointer.requireImport("./controllers", "createWebPointerController");
const triggerImpl = compact(ui.fn("ContextMenuTrigger"));
if (!compact(ui.fn("useContextMenu")).startsWith("exportfunctionuseContextMenu(){returnuseMenuContext(") ||
    !triggerImpl.includes("consthandleLongPress=isWeb?propsOnLongPress:handleNativeLongPress;") ||
    !triggerImpl.includes("assignRef(ctx.triggerRef,node)") ||
    !triggerImpl.includes("ctx.setAnchorRect(") || !triggerImpl.includes("ctx.setOpen(true)") ||
    !triggerImpl.includes("onLongPress={handleLongPress}") || /onTouch|onPointer|touchstart/.test(triggerImpl)) {
  skip("upstream or unknown menu trigger");
}
const controller = driver.fn("createWebPointerController");
for (const [name, value] of [["WEB_TOUCH_HOLD_MS", "180"], ["WEB_TOUCH_SLOP_PX", "6"]]) {
  const constant = driver.one(find(driver.tree, n => ts.isVariableDeclaration(n) && named(n.name, name)), name);
  if (constant.initializer?.getText() !== value) skip("changed touch threshold: " + name);
}
const timer = driver.one(find(controller, n => ts.isCallExpression(n) && compact(n.expression) === "timer.start"), "touch hold timer");
const host = compact(pointer.fn("PointerDriverHost"));
if (timer.arguments.length !== 2 || !named(timer.arguments[1], "WEB_TOUCH_HOLD_MS") ||
    compact(timer.arguments[0]) !== '()=>{if(phase==="pending"&&pid===downId)arm(last.x,last.y);}' ||
    !compact(controller).includes('phase="active";cleanups.push(host.capturePointer(pid),host.suspendSurfaces());') ||
    !host.includes("createWebPointerController(") || !host.includes("ctrl.onPointerDown(toSample(e),false)") || !host.includes("el.setPointerCapture(pid)") ||
    /onLongPress|onTouch|contextmenu/.test(host)) skip("changed touch drag activation");

const menu = one(find(chip, n => ts.isJsxElement(n) && named(n.openingElement.tagName, "ContextMenu")), "tab context menu");
const trigger = one(find(menu, n => ts.isJsxOpeningElement(n) && named(n.tagName, "ContextMenuTrigger")), "tab trigger");
if (!compact(trigger).includes("enabled={!isDragging}") || !compact(menu).includes("renderMenu(tab,") ||
    !compact(menu.openingElement).includes("key={tab.key}") || !compact(chip).includes("tab.target.kind") ||
    !compact(chip).includes("presentation.showCloseButton") || !compact(chip).includes("isClosingTab") ||
    !compact(chip).includes("isWeb&&isDragging") || /onLongPress|onTouch|onContextMenu|touchstart/.test(compact(chip))) {
  skip("upstream or changed tab gesture ownership");
}
insert(0, 'import { TabHoldMenu } from "../ww-tab-hold-menu";\n');
insert(menu.openingElement.end, '\n        {isWeb && tab.target.kind === "plugin" && presentation.showCloseButton && !isClosingTab ? <TabHoldMenu /> : null}');
const result = finish();
const helper = await readFile(new URL("tab-hold-menu.ts", import.meta.url), "utf8");
await writeFile(join(root, "screens/workspace/ww-tab-hold-menu.ts"), helper, { flag: "wx" }).catch(error => {
  if (error.code === "EEXIST") skip("helper destination already owned");
  throw error;
});
await writeFile(file, result);
console.log("[tabs:hold] applied");
