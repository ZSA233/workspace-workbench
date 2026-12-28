import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";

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
const newline = source.includes("\r\n") ? "\r\n" : "\n";
let result = source.replaceAll("\r\n", "\n");
if (result.includes("createUploadClient")) incompatible("upload adapter already installed");
function replace(anchor, replacement) {
  if (result.split(anchor).length !== 2) incompatible("expected one " + anchor.trim());
  result = result.replace(anchor, () => replacement);
}

// Keep the upstream picker, read/size checks, pending tray and attachment owner.
replace('  useHostRuntimeClient,', '  useHostRuntimeClient,\n  useHostRuntimeStore,');
replace('import { useFilePicker } from "@/hooks/use-file-picker";',
  'import { useFilePicker } from "@/hooks/use-file-picker";\nimport { createUploadClient } from "./file-upload";');
replace('  const uploadSelectedFiles = useCallback(', `  const uploadScope = useMemo(
    () => ({ serverId, agentId, workspaceId, cwd, signal: null as AbortSignal | null }),
    [serverId, agentId, workspaceId, cwd],
  );
  const uploadRuntime = useHostRuntimeStore();
  useLayoutEffect(() => {
    const controller = new AbortController();
    uploadScope.signal = controller.signal;
    return () => controller.abort();
  }, [uploadScope]);

  const uploadSelectedFiles = useCallback(`);
replace('      if (files.length === 0) return;\n      if (!client) {',
  `      const signal = uploadScope.signal;
      if (!signal || signal.aborted || files.length === 0) return;
      const uploadClient = isWeb
        ? createUploadClient(uploadRuntime, uploadScope.serverId, signal, t("workspace.terminal.hostDisconnected"))
        : client;
      if (!uploadClient) {`);
replace('        const uploaded = await uploadFileAttachments({ client, files });\n        addFiles(uploaded);\n      } catch (error) {',
  `        const uploaded = await uploadFileAttachments({ client: uploadClient, files });
        if (!signal.aborted) addFiles(uploaded);
      } catch (error) {
        if (signal.aborted) return;`);
replace('    [addFiles, client, t],','    [addFiles, client, t, uploadRuntime, uploadScope],');
replace('  const handlePickFile = useCallback(async () => {\n    if (!client) {',
  '  const handlePickFile = useCallback(async () => {\n    if (!isWeb && !client) {');
const picker = `const files = await pickFiles();
      if (!files) return;
      await uploadSelectedFiles(files);`;
if (result.split(picker).length !== 2) incompatible("missing or ambiguous system picker path");
if (ts.createSourceFile(path, result, ts.ScriptTarget.Latest, true).parseDiagnostics.length) {
  incompatible("invalid composer source");
}
await writeFile(file, result.replaceAll("\n", newline));
