import { writeFile } from "node:fs/promises";
import ts from "typescript";
import { find, named } from "./source-tree.mjs";
import { compact, optionalTab, stripPath } from "./optional-tab.mjs";

const { load, skip } = optionalTab("reveal");
const strip = await load(stripPath);
const { fn, tree, file, source, one, replace, finish } = await load("screens/workspace/workspace-tabs-scroll.web.ts");
const hook = fn("useWorkspaceTabsScroll");
const lifecycle = compact(hook);
if (/ResizeObserver|onViewportChange|onItemLayout|requestAnimationFrame|scrollIntoView/.test(lifecycle)) {
  skip("upstream or existing layout-aware reveal");
}
const row = compact(strip.fn("TabStrip"));
if (!row.includes("useWorkspaceTabsScroll(layout.requiresHorizontalScrollFallback,activeTabKey,tabKeys)") ||
    !compact(strip.fn("OverflowTabScrollView")).includes("onViewportChange:scroll.onViewportChange") ||
    /ResizeObserver|scrollIntoView/.test(row)) skip("changed tab viewport ownership");
const effect = one(find(hook, n => ts.isCallExpression(n) && named(n.expression, "useLayoutEffect") &&
  compact(n).includes("getRevealScrollDelta(")), "selection reveal effect");
const body = effect.arguments[0]?.body;
if (!body || !ts.isBlock(body) || !compact(body).includes("stripinstanceofHTMLElement") ||
    !compact(body).includes("strip.scrollLeft+=delta") || !compact(body).includes("strip.clientWidth") ||
    compact(effect.arguments[1] ?? effect) !== "[enabled,activeTabKey]" ||
    compact(body).includes("ResizeObserver")) skip("unexpected reveal lifecycle");
const start = one(body.statements.filter(n => ts.isVariableStatement(n) &&
  compact(n).startsWith("consttab=strip.querySelector(") && compact(n).includes("aria-selected")), "active tab lookup");
const end = body.statements.at(-1);
if (!ts.isIfStatement(end) || !compact(end).includes("strip.scrollLeft+=delta")) skip("unexpected scroll update");
const update = one(find(end, n => ts.isBinaryExpression(n) && compact(n) === "strip.scrollLeft+=delta"), "scroll delta");
// On first reveal leave room for the edge fade and late label sizing. The browser
// clamps scrollLeft at the content boundary. Never schedule a second scroll.
const original = (source.slice(start.getStart(tree), update.getStart(tree)) +
  "strip.scrollLeft += delta + (delta > 0 ? rightInset : 0)" +
  source.slice(update.end, end.end)).replace(/\r?\n(?=.)/g, "\n  ");
replace(start.getStart(tree), end.end, `const reveal = (rightInset = 0) => {
      ${original}
    };
    if (strip.clientWidth > 0 || typeof ResizeObserver === "undefined") {
      reveal();
      return;
    }
    // A retained Explorer can mount at zero width. Observe only until its first layout.
    let frame = 0;
    const cancel = () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      strip.removeEventListener("pointerdown", cancel);
      strip.removeEventListener("wheel", cancel);
    };
    const observer = new ResizeObserver(() => {
      if (strip.clientWidth === 0) return;
      observer.disconnect();
      // Allow the restored labels to lay out before WebKit clamps the offset.
      // One scroll only. A gesture or selection change cancels the pending work.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          cancel();
          reveal(16);
        });
      });
    });
    observer.observe(strip);
    strip.addEventListener("pointerdown", cancel, { passive: true });
    strip.addEventListener("wheel", cancel, { passive: true });
    return cancel;`);
await writeFile(file, finish());
console.log("[tabs:reveal] applied");
