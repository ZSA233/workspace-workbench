import {readFile, writeFile} from "node:fs/promises";
import {join} from "node:path";
import ts from "typescript";
import {editSource, find, named} from "./source-tree.mjs";

const base = "packages/app/src/agent-stream";
function incompatible(reason) {
  console.error(base + ": " + reason);
  process.exit(78);
}
async function open(name) {
  const path = join(process.argv[2], base, name);
  const source = await readFile(path, "utf8").catch(error => {
    if (error.code === "ENOENT") incompatible("missing " + name);
    throw error;
  });
  return {path, ...editSource(name, source, incompatible)};
}

const web = await open("strategy-web.tsx");
// Upstream now provides its own fill budget and manual paging. Keep both.
const manual = find(web.tree, n => ts.isPropertyAccessExpression(n) && named(n.name, "loadManual"));
if (manual.length) {
  console.log("Using upstream manual history paging.");
  process.exit(0);
}

const pager = await open("history-start-pagination.ts");
const owner = pager.one(find(pager.tree, n => ts.isFunctionDeclaration(n) &&
  named(n.name, "createHistoryStartPagination") && n.body), "history controller").body;
const marker = "wwFillPages";
if (find(owner, n => ts.isIdentifier(n) && named(n, marker)).length) {
  if (!find(web.tree, n => named(n, "importSession.actions.loadMore")).length) incompatible("partial fill adapter");
  process.exit(0);
}
const fill = pager.one(find(owner, n => ts.isBinaryExpression(n) &&
  n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(n.right) &&
  named(n.right.name, "isUnderfilled") && ts.isExpressionStatement(n.parent)), "underfill decision");
const geometry = fill.right.expression;
if (!ts.isIdentifier(geometry)) incompatible("unexpected history geometry");
function method(name) {
  return pager.one(find(owner, n => ts.isMethodDeclaration(n) && named(n.name, name) && n.body), name).body;
}
const retry = web.one(find(web.tree, n => ts.isJsxElement(n) &&
  named(n.openingElement.tagName, "button") &&
  find(n, child => named(child, "paneFind.retry")).length), "history retry");
const failed = web.one(find(retry.parent.parent, n => ts.isBinaryExpression(n) &&
  n.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
  ts.isPropertyAccessExpression(n.left) && named(n.left.name, "status") && named(n.right, "failed")),
  "history failure condition");
const guard = failed.parent;
if (!ts.isBinaryExpression(guard) || guard.right !== failed ||
    guard.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) incompatible("history guard");
const label = web.one(find(retry, n => ts.isCallExpression(n) && named(n.arguments[0], "paneFind.retry")), "retry label");

// Older clients will request page after page if thousands of tool calls
// collapse to a single row. End the fill normally and let the reader rearm it.
pager.insert(0, 'import { isWeb as wwIsWeb } from "@/constants/platform";\n');
pager.insert(owner.getStart() + 1, `
  const wwFillLimit = 3;
  let wwFillPages = 0;
  function wwCanStartPage(underfilled: boolean) {
    if (!wwIsWeb || !underfilled) {
      wwFillPages = 0;
      return true;
    }
    if (wwFillPages >= wwFillLimit) return false;
    wwFillPages++;
    return true;
  }`);
pager.insert(fill.parent.getStart(), `if (!wwCanStartPage(${geometry.text}.isUnderfilled)) {
      finish("dormant");
      return;
    }
    `);
pager.insert(method("rearm").getStart() + 1, `
      if ((state.status === "dormant" || state.status === "failed") && wwFillPages >= wwFillLimit) {
        wwFillPages--;
      }`);
pager.insert(method("reset").getStart() + 1, "\n      wwFillPages = 0;");
web.replace(guard.left.end, failed.end, "");
web.insert(label.getStart(), failed.getText() + " ? ");
web.insert(label.end, ' : t("importSession.actions.loadMore")');
const click = web.one(retry.openingElement.attributes.properties.filter(a =>
  ts.isJsxAttribute(a) && named(a.name, "onClick")), "history retry handler");
if (!click.initializer || !ts.isJsxExpression(click.initializer)) incompatible("unknown retry handler");
web.insert(0, 'import { Button as HistoryPageButton } from "@/components/ui/button";\n');
web.replace(retry.openingElement.getStart(), retry.openingElement.end,
  `<HistoryPageButton variant="ghost" size="sm" onPress=${click.initializer.getText()}>`);
web.replace(retry.closingElement.getStart(), retry.closingElement.end, "</HistoryPageButton>");
const sources = [pager.finish(), web.finish()];
await writeFile(pager.path, sources[0]);
await writeFile(web.path, sources[1]);
