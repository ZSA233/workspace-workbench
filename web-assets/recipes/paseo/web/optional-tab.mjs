import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";
import { editSource, find, named } from "./source-tree.mjs";

export const stripPath = "screens/workspace/tabs/tab-strip.tsx";
const printer = ts.createPrinter({ removeComments: true });
export const compact = node => printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile()).replace(/\s+/g, "");

// A structural mismatch only retires this optional CLI step. Never convert a
// failed read, transform bug or write failure into a successful preflight.
export function optionalTab(feature) {
  const root = join(process.argv[2], "packages/app/src");
  const skip = reason => {
    console.log(`[tabs:${feature}] skip: ${reason}`);
    process.exit(0);
  };
  async function load(path) {
    const file = join(root, path);
    const stat = await lstat(file).catch(error => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") skip(`missing ${path}`);
      throw error;
    });
    if (!stat.isFile()) skip(`not a regular source: ${path}`);
    const source = await readFile(file, "utf8");
    const edit = editSource(path, source, reason => skip(`${path}: ${reason}`));
    function fn(name) {
      return edit.one(find(edit.tree, n => ts.isFunctionDeclaration(n) && named(n.name, name)), name);
    }
    function requireImport(module, name) {
      const found = edit.tree.statements.some(n => ts.isImportDeclaration(n) &&
        named(n.moduleSpecifier, module) && !n.importClause?.isTypeOnly &&
        n.importClause?.namedBindings && ts.isNamedImports(n.importClause.namedBindings) &&
        n.importClause.namedBindings.elements.some(e => !e.isTypeOnly && !e.propertyName && named(e.name, name)));
      if (!found) skip(`${path}: changed import ${name} from ${module}`);
    }
    return { ...edit, fn, requireImport, file, source };
  }
  return { load, skip, root };
}
