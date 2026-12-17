import {readFile, writeFile} from "node:fs/promises";
import {join} from "node:path";

const root = join(process.argv[2], "packages/app/src");
const runtime = join(root, "runtime/host-runtime.ts");
const splash = join(root, "screens/startup-splash-screen.tsx");
function requireOnce(source, anchor, file) {
  if (source.split(anchor).length !== 2) {
    console.error("Incompatible web bootstrap structure in " + file);
    process.exit(78);
  }
}
// Without the desktop bridge, even constructing a desktop credential target
// can fail on engines that treat non-special schemes as opaque URLs.
const desktop = join(root, "desktop/daemon/local-credential.ts");
const credential = await readFile(desktop, "utf8");
const uri = "  const uri = hostConnectionUri(host.connection, host.serverId);";
requireOnce(credential, uri, desktop);
requireOnce(credential, 'getDesktopHost()?.invoke?.("desktop_local_credential"', desktop);
requireOnce(credential, 'const credential = await invoke(listen);', desktop);
const host = await readFile(runtime, "utf8");
const screen = await readFile(splash, "utf8");
const anchor = "    if (registryHasConnection(this.hosts, connectionWithHint)) {";
requireOnce(host, anchor, runtime);
requireOnce(host, "await this.bootstrapInitialConnectionHint(initialHint)", runtime);
requireOnce(screen, "  const isError = bootstrapState", splash);
requireOnce(screen, "          <LogoShimmer />\n        </View>", splash);
await writeFile(desktop, credential.replace(uri, "  if (!getDesktopHost()) return undefined;\n" + uri));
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
