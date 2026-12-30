import ts from "typescript";

// Inspect syntax rather than comments or spelling. Apply only the requested
// ranges to the original text so upstream formatting and line endings survive.
export function find(root, predicate) {
  const matches = [];
  function visit(node) {
    if (predicate(node)) matches.push(node);
    ts.forEachChild(node, visit);
  }
  visit(root);
  return matches;
}

export function named(node, name) {
  return !!node && (ts.isIdentifier(node) || ts.isStringLiteral(node)) && node.text === name;
}

export function unwrap(node) {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
}

export function editSource(file, source, incompatible) {
  function parse(text) {
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    if (tree.parseDiagnostics.length) incompatible("cannot parse TypeScript");
    return tree;
  }
  const tree = parse(source);
  function one(matches, why) {
    if (matches.length !== 1) incompatible("expected one " + why + ", found " + matches.length);
    return matches[0];
  }
  const edits = [];
  function replace(start, end, text) {
    if (source.includes("\r\n")) text = text.replace(/\r?\n/g, "\r\n");
    edits.push({ start, end, text });
  }
  function insert(position, text) {
    replace(position, position, text);
  }
  function finish() {
    let text = source;
    let cursor = text.length;
    for (const edit of edits.sort((a, b) => b.start - a.start)) {
      if (edit.start < 0 || edit.start > edit.end || edit.end > cursor) incompatible("overlapping edits");
      text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
      cursor = edit.start;
    }
    if (edits.length) parse(text);
    return text;
  }
  return { tree, one, replace, insert, finish };
}
