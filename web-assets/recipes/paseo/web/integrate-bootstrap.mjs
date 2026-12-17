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
const host = await readFile(runtime, "utf8");
const screen = await readFile(splash, "utf8");
const anchor = "    if (registryHasConnection(this.hosts, connectionWithHint)) {";
requireOnce(host, anchor, runtime);
requireOnce(host, "await this.bootstrapInitialConnectionHint(initialHint)", runtime);
requireOnce(screen, "  const isError = bootstrapState", splash);
requireOnce(screen, "          <LogoShimmer />\n        </View>", splash);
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
import { isBootstrapRetrying, subscribeToBootstrap } from "@/runtime/web-bootstrap";
` + screen.replace("  const isError = bootstrapState",
  "  const retrying = useSyncExternalStore(subscribeToBootstrap, isBootstrapRetrying, isBootstrapRetrying);\n  const isError = bootstrapState")
  .replace("          <LogoShimmer />\n        </View>", `          <LogoShimmer />
        </View>
        {retrying && (
          <Text accessibilityRole="alert" style={{ color: theme.colors.foreground, marginTop: 16 }}>
            {t("devices.status.reconnecting")}
          </Text>
        )}`));
