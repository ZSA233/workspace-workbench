import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";
import { editSource, find, named } from "./source-tree.mjs";

const root = join(process.argv[2], "packages/app/src/screens/workspace");
const path = "tabs/tab-strip.tsx";
const file = join(root, path);
function incompatible(reason) {
  console.error(path + ": " + reason);
  process.exit(78);
}
const source = await readFile(file, "utf8").catch(async error => {
  if (error.code !== "ENOENT") throw error;
  // Pre-TabStrip releases use a separate desktop row. Leave that UI alone.
  const legacy = await readFile(join(root, "workspace-desktop-tabs-row.tsx"), "utf8").catch(() => "");
  if (legacy.includes("layout.closeButtonPolicy") && legacy.includes("item.presentation.showCloseButton")) process.exit(0);
  incompatible("missing tab strip");
});
const { tree, one, replace, insert, finish } = editSource(path, source, incompatible);
const chip = one(find(tree, n => ts.isFunctionDeclaration(n) && named(n.name, "TabChip")), "TabChip");
const compact = n => n.getText(tree).replace(/\s+/g, "");
const binding = name => one(find(chip, n => ts.isVariableDeclaration(n) && named(n.name, name)), name);
const show = binding("showCloseButton");
const button = one(find(chip, n => ts.isJsxOpeningElement(n) && named(n.tagName, "Pressable") &&
  compact(n).includes("onPress={handleCloseButtonPress}")), "host close control");
const style = one(find(button, n => ts.isJsxAttribute(n) && named(n.name, "style")), "close style");
const overlay = one(find(chip, n => ts.isPropertyAccessExpression(n) &&
  compact(n) === "styles.tabTrailingOverlayReserved"), "reserved space");
const padding = one(find(chip, n => ts.isPropertyAccessExpression(n) &&
  compact(n) === "styles.tabWithReservedCloseButton"), "chip padding");
if (!show.initializer || compact(show.initializer) !== "allowCloseButton&&presentation.showCloseButton" ||
    compact(style) !== "style={styles.tabCloseButton}" ||
    !compact(binding("handleCloseButtonPress")).includes("onClose(tab.tabId)") ||
    !compact(button).includes("CLOSE_BUTTON_DRAG_BLOCKERS") ||
    !compact(button).includes("disabled={isClosingTab}") ||
    !compact(binding("reserveCloseButtonSpace")).includes("showCloseButton&&revealsWithoutHover") ||
    !compact(chip).includes("isWeb&&isDragging") || !compact(chip).includes("isActive&&isFocused") ||
    !compact(tree).includes('allowCloseButton={layout.closeButtonPolicy==="all"}')) {
  incompatible("unexpected close policy, drag protection or close dispatch");
}
// Reuse the original Pressable and its tabId, event blockers, translation and pending state.
// Keep the compact target inside the chip so it cannot cover the adjacent tab.
insert(show.parent.parent.getStart(tree),
  "const touchClose = isWeb && !allowCloseButton && isActive && revealsWithoutHover && presentation.showCloseButton;\n  ");
replace(show.initializer.getStart(tree), show.initializer.end, "(allowCloseButton && presentation.showCloseButton) || touchClose");
insert(padding.end, ",\n      touchClose && { paddingRight: 44 }");
const deps = one(find(chip, n => ts.isArrayLiteralExpression(n) &&
  n.elements.some(e => named(e, "reserveCloseButtonSpace"))), "chip style dependencies");
insert(deps.elements.at(-1).end, ", touchClose");
insert(overlay.end, ",\n              touchClose && { width: 40 }");
replace(style.getStart(tree), style.end,
  'style={[styles.tabCloseButton, touchClose && { right: 0, width: 40, height: "100%" }]}');
await writeFile(file, finish());
