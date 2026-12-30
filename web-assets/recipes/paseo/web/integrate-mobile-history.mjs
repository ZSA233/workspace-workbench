import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";
import { editSource, find, named, unwrap } from "./source-tree.mjs";

const path = "packages/app/src/agent-stream/model.ts";
const file = join(process.argv[2], path);
function incompatible(reason) {
  console.error(path + ": " + reason);
  process.exit(78);
}

const source = await readFile(file, "utf8").catch(error => {
  if (error.code === "ENOENT") incompatible("missing stream model");
  throw error;
});
const { tree, one, replace, finish } = editSource(path, source, incompatible);
const K = ts.SyntaxKind;
const binary = (n, operator) => ts.isBinaryExpression(n) && n.operatorToken.kind === operator;
const field = (node, name) => ts.isIdentifier(node) ? node.text === name :
  ts.isPropertyAccessExpression(node) && named(node.name, name);
const mobile = node => field(node, "isMobileBreakpoint");
const web = node => field(node, "platform");
const literal = node => ts.isStringLiteral(node) && node.text === "web";
function compares(node, a, b, operator = K.EqualsEqualsEqualsToken) {
  if (!binary(node, operator)) return false;
  const left = unwrap(node.left), right = unwrap(node.right);
  return (a(left) && b(right)) || (b(left) && a(right));
}
function excludesMobile(node) {
  return (ts.isPrefixUnaryExpression(node) && node.operator === K.ExclamationToken &&
    mobile(unwrap(node.operand))) ||
    compares(node, mobile, n => n.kind === K.FalseKeyword) ||
    compares(node, mobile, n => n.kind === K.TrueKeyword, K.ExclamationEqualsEqualsToken);
}
function terms(node) {
  node = unwrap(node);
  return binary(node, K.AmpersandAmpersandToken) ? [...terms(node.left), ...terms(node.right)] : [node];
}

// Follow the two slices instead of binding to a helper name, a particular
// threshold, or the names of its locals. Check the cap here and exercise its
// effect against the real render model in mobile-history.test.ts.
function historySlice(node, key) {
  if (!ts.isPropertyAssignment(node) || !named(node.name, key)) return false;
  const call = unwrap(node.initializer);
  return ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) &&
    named(call.expression.name, "slice") && ts.isIdentifier(call.expression.expression);
}
const prefix = one(find(tree, node => historySlice(node, "historyVirtualized")), "older history slice");
const suffix = one(prefix.parent.properties.filter(node => historySlice(node, "historyMounted")), "recent history slice");
const before = unwrap(prefix.initializer), after = unwrap(suffix.initializer);
const rows = before.expression.expression.text;
const [zero, pivot] = before.arguments;
if (before.arguments.length !== 2 || !ts.isNumericLiteral(zero) || zero.text !== "0" ||
    !ts.isIdentifier(pivot) || !named(after.expression.expression, rows) ||
    after.arguments.length !== 1 || !named(after.arguments[0], pivot.text)) incompatible("unpaired history slices");
let block = prefix.parent;
while (block && !ts.isBlock(block)) block = block.parent;
if (!block) incompatible("missing history scope");
const declarations = block.statements.filter(ts.isVariableStatement)
  .flatMap(s => [...s.declarationList.declarations]).filter(d => d.initializer);
const windowStart = one(declarations.filter(d => named(d.name, pivot.text)), "history boundary");
const cap = one(find(windowStart.initializer, n => ts.isPropertyAssignment(n) &&
  named(n.name, "maxMountedCount")), "mounted history cap");
if (named(unwrap(cap.initializer), "Infinity")) incompatible("unbounded history");

function longHistory(node) {
  const length = binary(node, K.GreaterThanToken) ? unwrap(node.left) :
    binary(node, K.LessThanToken) ? unwrap(node.right) : null;
  return length && ts.isPropertyAccessExpression(length) &&
    named(length.expression, rows) && named(length.name, "length");
}
const policy = one(declarations.map(d => terms(d.initializer)).filter(parts =>
  parts.some(n => compares(n, web, literal)) && parts.some(longHistory)), "web history policy");
const references = policy.filter(n => find(n, t => ts.isIdentifier(t) && mobile(t)).length);
if (!references.length) {
  // An upstream fix (or a second application) still runs the behavioral tests.
  console.log("Web history has no mobile exclusion. Verifying upstream behavior.");
} else {
  let term = one(references, "mobile breakpoint check");
  if (!excludesMobile(term)) incompatible("unsupported mobile condition");
  // Remove just this operand and its adjoining &&. Preserve other feature
  // checks, evaluation order, any parenthesized groups and native rendering.
  while (ts.isParenthesizedExpression(term.parent)) term = term.parent;
  const parent = term.parent;
  if (!binary(parent, K.AmpersandAmpersandToken)) incompatible("expected a conjunction");
  const first = parent.left === term;
  const start = first ? term.getStart(tree) : parent.left.end;
  const end = first ? parent.right.getStart(tree) : term.end;
  if (source.slice(start, end).includes("/")) {
    // Keep adjacent comments (including newlines terminating line comments).
    replace(term.getStart(tree), term.end, "");
    replace(parent.operatorToken.getStart(tree), parent.operatorToken.end, "");
  } else {
    replace(start, end, "");
  }
  await writeFile(file, finish());
}
