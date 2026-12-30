import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";
import { editSource, find, named } from "./source-tree.mjs";

const path = "packages/app/src/timeline/fetch-agent-timeline-once.ts";
const file = join(process.argv[2], path);
function incompatible(reason) {
  console.error(path + ": " + reason);
  process.exit(78);
}
const source = await readFile(file, "utf8").catch(error => {
  if (error.code === "ENOENT") incompatible("missing timeline reader");
  throw error;
});
const { tree, one, replace, insert, finish } = editSource(path, source, incompatible);

// Stay inside the upstream per-client in-flight map. This keeps shared
// requests and the newer fresh-read option under their original owner.
const pathName = "./ww-timeline-page";
const name = "readBoundedTimelinePage";
const reads = find(tree, n => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)
  && named(n.expression.name, "fetchAgentTimeline"));
const installed = tree.statements.filter(n => ts.isImportDeclaration(n) && named(n.moduleSpecifier, pathName));
if (installed.length) {
  if (installed.length !== 1 || reads.length ||
      find(tree, n => ts.isCallExpression(n) && named(n.expression, name)).length !== 1) {
    incompatible("ambiguous timeline adapter");
  }
} else {
  const call = one(reads, "timeline read");
  const client = call.expression.expression;
  if (!ts.isIdentifier(client) || call.questionDotToken || call.expression.questionDotToken ||
      call.arguments.length !== 2 || call.arguments.some(ts.isSpreadElement) ||
      find(tree, n => ts.isIdentifier(n) && named(n, name)).length) {
    incompatible("unsupported timeline read");
  }
  insert(0, `import { ${name} } from "${pathName}";\n`);
  replace(call.expression.getStart(tree), call.expression.end, name);
  insert(call.arguments[0].getStart(tree), client.text + ", ");
  await writeFile(file, finish());
}
