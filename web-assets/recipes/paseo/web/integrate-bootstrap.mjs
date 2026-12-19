import {readFile, writeFile} from "node:fs/promises";
import {join, relative} from "node:path";
import ts from "typescript";

const root = join(process.argv[2], "packages/app/src");
const runtime = join(root, "runtime/host-runtime.ts");
const probe = join(root, "utils/test-daemon-connection.ts");
const splash = join(root, "screens/startup-splash-screen.tsx");
const desktop = join(root, "desktop/daemon/local-credential.ts");

function incompatible(file, reason) {
  console.error("packages/app/src/" + relative(root, file) + ": " + reason);
  process.exit(78);
}

async function readSource(file) {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (file === desktop) return null;
    incompatible(file, "missing required web bootstrap source");
  }
}

function requireOnce(source, anchor, file) {
  if (source.split(anchor).length !== 2) {
    incompatible(file, "expected exactly one " + anchor.trim());
  }
}

// Check both cold-boot probes and regular clients. A missing helper alone
// cannot distinguish an upstream removal from a broken/partial migration.
function inspectConnection(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  if (tree.parseDiagnostics.length) incompatible(file, "cannot parse TypeScript");
  let legacy = false, callbacks = 0, webSocket = false;
  function visit(node) {
    if (ts.isIdentifier(node) || ts.isStringLiteral(node)) {
      if (["localCredential", "readDesktopManagedLocalCredential", "desktop_local_credential"].includes(node.text)
          || node.text.endsWith("/local-credential")) legacy = true;
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      if (node.expression.text === "buildDaemonWebSocketUrl") webSocket = true;
      if (node.expression.text === "readDesktopManagedLocalCredential") {
        const arrow = node.parent;
        if (ts.isArrowFunction(arrow) && ts.isPropertyAssignment(arrow.parent)
            && arrow.parent.name.getText(tree) === "localCredential") callbacks++;
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  if (!webSocket) incompatible(file, "missing direct WebSocket connection");
  return {legacy, callbacks};
}

const host = await readSource(runtime);
const screen = await readSource(splash);
const clientAuth = inspectConnection(runtime, host);
const probeAuth = inspectConnection(probe, await readSource(probe));
const credential = await readSource(desktop);
let patchedCredential;
if (credential === null) {
  // Private IPC removed this desktop-only lookup. Leave network auth upstream.
  for (const [file, auth] of [[runtime, clientAuth], [probe, probeAuth]]) {
    if (auth.legacy) incompatible(file, "desktop credential reference remains without desktop/daemon/local-credential.ts");
  }
} else {
  // On legacy clients an opaque tcp: URL can fail before the WebSocket opens.
  requireOnce(host, 'from "@/desktop/daemon/local-credential"', runtime);
  if (clientAuth.callbacks !== 2) incompatible(runtime, "expected desktop credential callbacks for client and probe");
  if (!probeAuth.legacy) incompatible(probe, "missing legacy credential forwarding");
  const uri = "  const uri = hostConnectionUri(host.connection, host.serverId);";
  requireOnce(credential, "export async function readDesktopManagedLocalCredential(", desktop);
  requireOnce(credential, uri, desktop);
  requireOnce(credential, 'getDesktopHost()?.invoke?.("desktop_local_credential"', desktop);
  requireOnce(credential, "const credential = await invoke(listen);", desktop);
  patchedCredential = credential.replace(uri, "  if (!getDesktopHost()) return undefined;\n" + uri);
}

const anchor = "    if (registryHasConnection(this.hosts, connectionWithHint)) {";
requireOnce(host, anchor, runtime);
requireOnce(host, "await this.bootstrapInitialConnectionHint(initialHint)", runtime);
requireOnce(screen, "  const isError = bootstrapState", splash);
requireOnce(screen, "          <LogoShimmer />\n        </View>", splash);
if (patchedCredential !== undefined) await writeFile(desktop, patchedCredential);
const imports = 'import { connectWebEntry, matchesPage } from "./web-bootstrap";\n';
await writeFile(runtime, imports + host.replace(anchor, `    if (
      isWeb && typeof window !== "undefined" && connectionWithHint.type === "directTcp" &&
      matchesPage(hint.listen, connectionWithHint.useTls ?? false, window.location.origin)
    ) {
      await connectWebEntry(
        () => registryHasConnection(this.hosts, connectionWithHint),
        (timeoutMs) => this.probeAndUpsertConnection({ connection: connectionWithHint, timeoutMs }),
        (error) => Boolean(getConnectionHelloRejection(error)),
        delay,
      );
      return true;
    }
` + anchor));
await writeFile(splash, `import { useSyncExternalStore } from "react";
import { bootstrapIssue, subscribeToBootstrap, chooseManualSetup } from "@/runtime/web-bootstrap";
` + screen.replace("  const isError = bootstrapState",
  "  const issue = useSyncExternalStore(subscribeToBootstrap, bootstrapIssue, bootstrapIssue);\n  const isError = bootstrapState")
  .replace("          <LogoShimmer />\n        </View>", `          <LogoShimmer />
        </View>
        {issue && (
          <View style={{ alignItems: "center", marginTop: 16, gap: 12 }}>
            <Text accessibilityRole="alert" style={{ color: theme.colors.foreground, textAlign: "center" }}>
              {issue === "retry" ? t("devices.status.reconnecting") : issue}
            </Text>
            {issue !== "retry" && (
              <View style={{ flexDirection: "row", gap: 12 }}>
                <Button variant="default" onPress={() => window.location.reload()}>重新打开</Button>
                <Button variant="outline" onPress={chooseManualSetup}>手动连接</Button>
              </View>
            )}
          </View>
        )}`));
