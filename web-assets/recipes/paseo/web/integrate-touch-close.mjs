import { writeFile } from "node:fs/promises";
import ts from "typescript";
import { find, named } from "./source-tree.mjs";
import { compact, optionalTab, stripPath } from "./optional-tab.mjs";

const { load, skip } = optionalTab("compact-close");
const { fn, tree, requireImport, file, one, replace, insert, finish } = await load(stripPath);
const chip = fn("TabChip");
if (compact(chip).includes("touchClose")) skip("compact close already installed");
requireImport("@/hooks/hover-reveal", "useRevealsWithoutHover");
requireImport("@/constants/platform", "isWeb");
if (find(chip, n => (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) &&
    named(n.tagName, "Pressable")).length !== 1) skip("changed chip actions");
const policy = await load("screens/workspace/workspace-tab-layout.ts");
const layout = policy.fn("computeWorkspaceTabLayout");
const rule = policy.one(find(layout, n => ts.isVariableDeclaration(n) && named(n.name, "closeButtonPolicy")), "close policy");
if (!rule.initializer || compact(rule.initializer) !== 'input.compact?"none":"all"') skip("upstream compact close policy");
const hover = await load("hooks/hover-reveal.ts");
if (!compact(hover.fn("resolveRevealsWithoutHover")).includes("return!pointer.finePointer||isCompact;") ||
    !compact(hover.fn("useRevealsWithoutHover")).includes("returnresolveRevealsWithoutHover(usePointerCapabilities(),useIsCompactFormFactor());")) {
  skip("unknown touch visibility policy");
}
const binding = name => one(find(chip, n => ts.isVariableDeclaration(n) && named(n.name, name)), name);
const show = binding("showCloseButton");
const button = one(find(chip, n => ts.isJsxOpeningElement(n) && named(n.tagName, "Pressable") &&
  compact(n).includes("onPress={handleCloseButtonPress}")), "host close control");
const style = one(find(button, n => ts.isJsxAttribute(n) && named(n.name, "style")), "close style");
const overlay = one(find(chip, n => ts.isPropertyAccessExpression(n) &&
  compact(n) === "styles.tabTrailingOverlayReserved"), "reserved space");
const padding = one(find(chip, n => ts.isPropertyAccessExpression(n) &&
  compact(n) === "styles.tabWithReservedCloseButton"), "chip padding");
if (!ts.isVariableStatement(show.parent.parent) || !show.initializer || compact(show.initializer) !== "allowCloseButton&&presentation.showCloseButton" ||
    compact(style) !== "style={styles.tabCloseButton}" ||
    !compact(binding("handleCloseButtonPress")).includes("onClose(tab.tabId)") ||
    !compact(button).includes("CLOSE_BUTTON_DRAG_BLOCKERS") ||
    !compact(button).includes("disabled={isClosingTab}") ||
    !compact(binding("reserveCloseButtonSpace")).includes("showCloseButton&&revealsWithoutHover") ||
    !compact(chip).includes("isWeb&&isDragging") || !compact(chip).includes("isActive&&isFocused") ||
    !compact(tree).includes('allowCloseButton={layout.closeButtonPolicy==="all"}')) {
  skip("unexpected close policy, drag protection or close dispatch");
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
console.log("[tabs:compact-close] applied");
