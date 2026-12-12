import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const adapterModule = "@/utils/access-download";
// EX_CONFIG distinguishes a deterministic upstream mismatch from CI or I/O errors.
export class UnsupportedDownloadFlow extends Error {}

function find(node, predicate) {
  const result = [];
  function visit(child) {
    if (predicate(child)) result.push(child);
    ts.forEachChild(child, visit);
  }
  visit(node);
  return result;
}

function one(file, label, matches) {
  if (matches.length !== 1) {
    throw new UnsupportedDownloadFlow(`${file.fileName}: expected one ${label}, found ${matches.length}`);
  }
  return matches[0];
}

const named = (node, name) =>
  Boolean(node && (ts.isIdentifier(node) || ts.isStringLiteral(node)) && node.text === name);
const member = (node, object, property) =>
  ts.isPropertyAccessExpression(node) && named(node.expression, object) && named(node.name, property);

function parse(path, text) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  if (file.parseDiagnostics.length) throw new UnsupportedDownloadFlow(`${path}: cannot parse TypeScript`);
  return file;
}

function insertBefore(file, node, lines) {
  const start = node.getStart(file);
  const line = file.getLineAndCharacterOfPosition(start).line;
  const indent = file.text.slice(file.getLineStarts()[line], start).match(/^\s*/)[0];
  const eol = file.text.includes("\r\n") ? "\r\n" : "\n";
  return { start, end: start, text: [...lines, ""].join(eol + indent) };
}

function edit(file, edits) {
  let text = file.text;
  for (const { start, end, text: replacement } of edits.sort((a, b) => b.start - a.start)) {
    text = text.slice(0, start) + replacement + text.slice(end);
  }
  return parse(file.fileName, text).text;
}

function integrateStore(file) {
  const imports = file.statements.filter(ts.isImportDeclaration);
  if (imports.some(({ moduleSpecifier }) => named(moduleSpecifier, adapterModule))) {
    throw new UnsupportedDownloadFlow(`${file.fileName}: download adapter is already installed`);
  }
  const method = one(file, "startDownload implementation", find(file, ts.isPropertyAssignment).filter(
    (node) => named(node.name, "startDownload") && ts.isArrowFunction(node.initializer) && ts.isBlock(node.initializer.body),
  )).initializer;
  const params = method.parameters[0]?.name;
  if (!params || !ts.isObjectBindingPattern(params)) {
    throw new UnsupportedDownloadFlow(`${file.fileName}: expected download options`);
  }
  function option(key) {
    return one(file, key, params.elements.filter((item) =>
      named(item.propertyName ?? item.name, key) && ts.isIdentifier(item.name),
    )).name.text;
  }
  const serverId = option("serverId");
  const requestToken = option("requestFileDownloadToken");
  const { tryBlock } = one(file, "startDownload try block", method.body.statements.filter(ts.isTryStatement));
  const bindings = tryBlock.statements.filter(ts.isVariableStatement).flatMap(
    (statement) => statement.declarationList.declarations.map((declaration) => ({ statement, declaration })),
  );
  const { statement: request, declaration: { name: token } } = one(file, "file download token request", bindings.filter(
    ({ declaration: { name, initializer } }) =>
      ts.isIdentifier(name) && initializer && ts.isAwaitExpression(initializer) &&
      ts.isCallExpression(initializer.expression) && named(initializer.expression.expression, requestToken),
  ));
  const { statement: filename, declaration: { name: filenameBinding } } = one(file, "resolved download filename", bindings.filter(
    ({ declaration: { name, initializer } }) =>
      ts.isIdentifier(name) && initializer && ts.isBinaryExpression(initializer) &&
      initializer.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
      member(initializer.left, token.text, "fileName"),
  ));
  const { statement: transport } = one(file, "normal download transport selection", bindings.filter(
    ({ declaration: { initializer } }) =>
      initializer && ts.isCallExpression(initializer) && named(initializer.expression, "resolveDaemonDownloadTarget"),
  ));
  // Require a real rejecting branch, not an arbitrary reference to the token.
  function rejectsMissingToken(expression) {
    const node = ts.skipParentheses(expression);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
      return rejectsMissingToken(node.left) || rejectsMissingToken(node.right);
    }
    return ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken &&
      member(ts.skipParentheses(node.operand), token.text, "token");
  }
  const tokenGuard = tryBlock.statements.some((node) =>
    ts.isIfStatement(node) && request.end <= node.pos && node.end <= filename.pos &&
    rejectsMissingToken(node.expression) &&
    (ts.isThrowStatement(node.thenStatement) ||
      (ts.isBlock(node.thenStatement) && node.thenStatement.statements.some(ts.isThrowStatement))),
  );
  if (!tokenGuard || filename.end > transport.pos) {
    throw new UnsupportedDownloadFlow(`${file.fileName}: expected a checked token and filename before transport selection`);
  }

  // Infer the store getter and download ID from the existing success path.
  const completions = find(tryBlock, ts.isCallExpression).filter(({ expression, arguments: args }) =>
    ts.isPropertyAccessExpression(expression) && named(expression.name, "completeDownload") &&
    ts.isCallExpression(expression.expression) && ts.isIdentifier(expression.expression.expression) &&
    !expression.expression.arguments.length && args.length === 1 && ts.isIdentifier(args[0]),
  );
  const [getter, id] = one(file, "consistent download owner", [...new Set(completions.map(
    (call) => call.expression.expression.expression.text + ":" + call.arguments[0].text,
  ))]).split(":");
  if (!imports.length) throw new UnsupportedDownloadFlow(`${file.fileName}: expected TypeScript imports`);
  return edit(file, [
    insertBefore(file, imports[0], [`import { tryAccessDownload } from "${adapterModule}";`]),
    insertBefore(file, transport, [
      "if (",
      "  await tryAccessDownload({",
      serverId === "serverId" ? "    serverId," : `    serverId: ${serverId},`,
      `    token: ${token.text}.token,`,
      `    filename: ${filenameBinding.text},`,
      "  })",
      ") {",
      `  ${getter}().dismissDownload(${id});`,
      "  return;",
      "}",
    ]),
  ]);
}

export async function integrateDownloadHandoff(source) {
  const path = join(source, "packages/app/src/stores/download-store.ts");
  let original;
  try {
    original = await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") throw new UnsupportedDownloadFlow(`Missing ${path}`);
    throw error;
  }
  await writeFile(path, integrateStore(parse(path, original)));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error("Expected the extracted Paseo source directory");
  try {
    await integrateDownloadHandoff(resolve(process.argv[2]));
  } catch (error) {
    if (!(error instanceof UnsupportedDownloadFlow)) throw error;
    console.error(error.message);
    process.exitCode = 78;
  }
}
