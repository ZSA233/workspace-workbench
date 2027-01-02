import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";
import { editSource, find, named } from "./source-tree.mjs";

const root = join(process.argv[2], "packages/app/src/screens/workspace");
const path = "workspace-tabs-scroll.web.ts";
function incompatible(reason) {
  console.error(path + ": " + reason);
  process.exit(78);
}
// The earlier desktop row has a different scrolling contract.
await readFile(join(root, "tabs/tab-strip.tsx"), "utf8").catch(error => {
  if (error.code === "ENOENT") process.exit(0);
  throw error;
});
const file = join(root, path);
const source = await readFile(file, "utf8").catch(error => {
  if (error.code === "ENOENT") incompatible("missing Web scroll hook");
  throw error;
});
const { tree, one, replace, finish } = editSource(path, source, incompatible);
const compact = n => n.getText(tree).replace(/\s+/g, "");
const hook = one(find(tree, n => ts.isFunctionDeclaration(n) && named(n.name, "useWorkspaceTabsScroll")), "scroll hook");
const effect = one(find(hook, n => ts.isCallExpression(n) && named(n.expression, "useLayoutEffect") &&
  compact(n).includes("getRevealScrollDelta(")), "selection reveal effect");
const body = effect.arguments[0]?.body;
if (!body || !ts.isBlock(body) || !compact(body).includes("stripinstanceofHTMLElement") ||
    !compact(body).includes("strip.scrollLeft+=delta") || !compact(body).includes("strip.clientWidth") ||
    compact(effect.arguments[1] ?? effect) !== "[enabled,activeTabKey]" ||
    compact(body).includes("ResizeObserver")) incompatible("unexpected reveal lifecycle");
const start = one(body.statements.filter(n => ts.isVariableStatement(n) &&
  compact(n).startsWith("consttab=strip.querySelector(") && compact(n).includes("aria-selected")), "active tab lookup");
const end = body.statements.at(-1);
if (!ts.isIfStatement(end) || !compact(end).includes("strip.scrollLeft+=delta")) incompatible("unexpected scroll update");
const original = source.slice(start.getStart(tree), end.end).replace(/\r?\n/g, "\n  ");
replace(start.getStart(tree), end.end, `const reveal = () => {
      ${original}
    };
    if (strip.clientWidth > 0 || typeof ResizeObserver === "undefined") {
      reveal();
      return;
    }
    // A retained Explorer can mount at zero width. Observe only until its first layout.
    const observer = new ResizeObserver(() => {
      if (strip.clientWidth === 0) return;
      observer.disconnect();
      reveal();
    });
    observer.observe(strip);
    return () => observer.disconnect();`);
await writeFile(file, finish());
