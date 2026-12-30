import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";
import { editSource, find, named, unwrap } from "./source-tree.mjs";

const path = "packages/app/src/composer/index.tsx";
const file = join(process.argv[2], path);
function incompatible(reason) {
  console.error(path + ": " + reason);
  process.exit(78);
}
const source = await readFile(file, "utf8").catch(error => {
  if (error.code === "ENOENT") incompatible("missing composer");
  throw error;
});
const { tree, one, insert, replace, finish } = editSource(path, source, incompatible);
const calls = (body, name) => find(body, node => ts.isCallExpression(node) && named(node.expression, name));
const absent = (node, name) => ts.isPrefixUnaryExpression(node) &&
  node.operator === ts.SyntaxKind.ExclamationToken && named(unwrap(node.operand), name);

function exits(statement) {
  return ts.isReturnStatement(statement) ||
    (ts.isBlock(statement) && statement.statements.some(ts.isReturnStatement));
}

function callback(name) {
  const decl = one(find(tree, n => ts.isVariableDeclaration(n) && named(n.name, name)), name);
  const call = decl.initializer;
  if (!call || !ts.isCallExpression(call) || !named(call.expression, "useCallback")) incompatible(name);
  const [fn, deps] = call.arguments;
  if (!fn || !ts.isArrowFunction(fn) || !ts.isBlock(fn.body) || !deps || !ts.isArrayLiteralExpression(deps)) {
    incompatible("unsupported callback " + name);
  }
  const guard = one(fn.body.statements.filter(s => ts.isIfStatement(s) &&
    absent(unwrap(s.expression), "client")), name + " client guard");
  const attempt = one(fn.body.statements.filter(ts.isTryStatement), name + " attempt");
  if (guard.end > attempt.getStart(tree) || !exits(guard.thenStatement)) incompatible("unexpected client guard");
  return { statement: decl.parent.parent, deps, guard, attempt };
}

if (find(tree, n => ts.isIdentifier(n) && n.text === "createUploadClient").length) {
  incompatible("upload adapter already installed");
}
function imports(path) {
  return tree.statements.flatMap(n => {
    if (!ts.isImportDeclaration(n) || !named(n.moduleSpecifier, path) || n.importClause?.isTypeOnly) return [];
    const bindings = n.importClause?.namedBindings;
    return bindings && ts.isNamedImports(bindings) ? bindings.elements.filter(item => !item.isTypeOnly) : [];
  });
}
const runtime = imports("@/runtime/host-runtime");
const hook = one(runtime.filter(n => named(n.name, "useHostRuntimeClient")), "client hook");
if (!runtime.some(n => named(n.name, "useHostRuntimeStore"))) insert(hook.end, ", useHostRuntimeStore");
const pickerImport = one(imports("@/hooks/use-file-picker").filter(n => named(n.name, "useFilePicker")), "picker hook");
insert(pickerImport.parent.parent.parent.end, '\nimport { createUploadClient } from "./file-upload";');

// Keep the upstream picker, read/size checks, pending tray and attachment owner.
const picker = callback("handlePickFile");
const pick = one(calls(picker.attempt.tryBlock, "pickFiles"), "system picker");
const submit = one(calls(picker.attempt.tryBlock, "uploadSelectedFiles"), "picker handoff");
if (!ts.isAwaitExpression(pick.parent) || !ts.isVariableDeclaration(pick.parent.parent) ||
    !named(pick.parent.parent.name, "files") || !ts.isAwaitExpression(submit.parent) ||
    !named(submit.arguments[0], "files") || pick.end >= submit.getStart(tree)) incompatible("unexpected picker handoff");
one(picker.attempt.tryBlock.statements.filter(s => ts.isIfStatement(s) && absent(s.expression, "files") &&
  exits(s.thenStatement) && s.pos >= pick.end && s.end < submit.getStart(tree)), "picker cancellation");
insert(picker.guard.expression.getStart(tree), "!isWeb && ");

const upload = callback("uploadSelectedFiles");
const { attempt, deps, guard } = upload;
const send = one(calls(attempt.tryBlock, "uploadFileAttachments"), "file upload");
const add = one(calls(attempt.tryBlock, "addFiles"), "upload receipt");
const options = send.arguments[0];
if (!ts.isAwaitExpression(send.parent) || !ts.isVariableDeclaration(send.parent.parent) ||
    !named(send.parent.parent.name, "uploaded") || !options || !ts.isObjectLiteralExpression(options) ||
    !named(add.arguments[0], "uploaded") || !ts.isExpressionStatement(add.parent) ||
    add.parent.parent !== attempt.tryBlock || !attempt.catchClause || send.end > add.getStart(tree)) {
  incompatible("unsupported upload receipt");
}
const option = key => one(options.properties.filter(p => ts.isShorthandPropertyAssignment(p) &&
  named(p.name, key)), key + " option");
option("files");
const client = option("client");
for (const key of ["client", "t", "addFiles"]) one(deps.elements.filter(n => named(n, key)), key + " dependency");

insert(upload.statement.getStart(tree), `const uploadScope = useMemo(
    () => ({ serverId, agentId, workspaceId, cwd, signal: null as AbortSignal | null }),
    [serverId, agentId, workspaceId, cwd],
  );
  const uploadRuntime = useHostRuntimeStore();
  useLayoutEffect(() => {
    const controller = new AbortController();
    uploadScope.signal = controller.signal;
    return () => controller.abort();
  }, [uploadScope]);

  `);
insert(guard.getStart(tree), `const signal = uploadScope.signal;
      if (!signal || signal.aborted) return;
      const uploadClient = isWeb
        ? createUploadClient(uploadRuntime, uploadScope.serverId, signal, t("workspace.terminal.hostDisconnected"))
        : client;
      `);
replace(guard.expression.getStart(tree), guard.expression.end, "!uploadClient");
insert(client.end, ": uploadClient");
insert(add.getStart(tree), "if (!signal.aborted) ");
insert(attempt.catchClause.block.getStart(tree) + 1, "\n        if (signal.aborted) return;");
insert(deps.elements.at(-1).end, ", uploadRuntime, uploadScope");
await writeFile(file, finish());
