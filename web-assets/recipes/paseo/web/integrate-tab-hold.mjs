import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";
import { editSource, find, named } from "./source-tree.mjs";

const path = "packages/app/src/screens/workspace/tabs/tab-strip.tsx";
const file = join(process.argv[2], path);
function incompatible(reason) {
  console.error(path + ": " + reason);
  process.exit(78);
}
// integrate-touch-close has already checked for the pre-TabStrip desktop row.
const source = await readFile(file, "utf8").catch(error => {
  if (error.code === "ENOENT") process.exit(0);
  throw error;
});
const { tree, one, insert, finish } = editSource(path, source, incompatible);
const chip = one(find(tree, n => ts.isFunctionDeclaration(n) && named(n.name, "TabChip")), "TabChip");
const menu = one(find(chip, n => ts.isJsxElement(n) && named(n.openingElement.tagName, "ContextMenu")), "tab context menu");
const trigger = one(find(menu, n => ts.isJsxOpeningElement(n) && named(n.tagName, "ContextMenuTrigger")), "tab trigger");
const compact = n => n.getText(tree).replace(/\s+/g, "");
if (!compact(trigger).includes("enabled={!isDragging}") || !compact(menu).includes("renderMenu(tab,") ||
    !compact(menu.openingElement).includes("key={tab.key}") || !compact(chip).includes("tab.target.kind") ||
    !compact(chip).includes("presentation.showCloseButton") || source.includes("TabHoldMenu")) {
  incompatible("unexpected tab gesture ownership");
}
insert(0, 'import { TabHoldMenu } from "../ww-tab-hold-menu";\n');
insert(menu.openingElement.end, '\n        {isWeb && tab.target.kind === "plugin" && presentation.showCloseButton && !isClosingTab ? <TabHoldMenu /> : null}');
await writeFile(file, finish());
