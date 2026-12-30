import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";

const script = fileURLToPath(new URL("../recipes/paseo/web/integrate-bootstrap.mjs", import.meta.url));
const runtime = "runtime/host-runtime.ts";
const probe = "utils/test-daemon-connection.ts";
const splash = "screens/startup-splash-screen.tsx";
const desktop = "desktop/daemon/local-credential.ts";
const host = `
const client = {password: host.password, url: buildDaemonWebSocketUrl(connection.endpoint)};
async function boot() {
    await this.bootstrapInitialConnectionHint(initialHint);
    if (registryHasConnection(this.hosts, connectionWithHint)) {
      return true;
    }
}
`;
const sources = {
  [runtime]: host,
  [probe]: "const config = {password: options.password, url: buildDaemonWebSocketUrl(connection.endpoint)};",
  [splash]: "  const isError = bootstrapState.splashError;\n  return <View testID='startup-splash'>\n        <View><LogoShimmer /></View>\n      </View>;",
};
const callback = "localCredential: () => readDesktopManagedLocalCredential({serverId: host.serverId, connection})";
const legacy = {
  ...sources,
  [runtime]: `import {readDesktopManagedLocalCredential} from "@/desktop/daemon/local-credential";
    const regular = {${callback}};
    connectToDaemon(connection, {${callback}});
    ${host}`,
  [probe]: "const config = {localCredential: options.localCredential, url: buildDaemonWebSocketUrl(connection.endpoint)};",
  [desktop]: `export async function readDesktopManagedLocalCredential(
  host, invoke = (listen) => getDesktopHost()?.invoke?.("desktop_local_credential", {listen})
) {
  const uri = hostConnectionUri(host.connection, host.serverId);
  const listen = parseHostTarget(uri);
  const credential = await invoke(listen);
  return credential;
}`,
};

async function fixture(t, files) {
  const root = await mkdtemp(join(tmpdir(), "bootstrap-recipe-"));
  t.after(() => rm(root, {recursive: true, force: true}));
  const path = (file) => join(root, "packages/app/src", file);
  for (const [file, contents] of Object.entries(files)) {
    if (contents === null) continue;
    await mkdir(dirname(path(file)), {recursive: true});
    await writeFile(path(file), contents);
  }
  const run = () => spawnSync(process.execPath, [script, root], {encoding: "utf8"});
  return {run, path, read: file => readFile(path(file), "utf8")};
}

test("web startup keeps native network auth and never recreates the removed helper", async t => {
  const project = await fixture(t, sources);
  const result = project.run();
  assert.equal(result.status, 0, result.stderr);
  await assert.rejects(project.read(desktop), {code: "ENOENT"});
  assert.equal(await project.read(probe), sources[probe]);
  const client = await project.read(runtime);
  assert.match(client, /password: host.password/);
  assert.doesNotMatch(client, /localCredential|getDesktopHost/);
  assert.match(client, /matchesPage[\s\S]*await connectWebEntry[\s\S]*getConnectionHelloRejection/);
  assert.match(await project.read(splash), /重新打开[\s\S]*手动连接/);
});

test("a replaced splash logo and reformatted startup hooks retain recovery inside the startup surface", async t => {
  const updated = sources[splash].replace("<View><LogoShimmer /></View>", "<StartupSplashLogo color={theme.colors.foreground} />")
    .replace("isError =", "isError=\n").replaceAll("\n", "\r\n");
  const newer = host.replace("if (registryHasConnection(this.hosts, connectionWithHint)) {",
    "if (registryHasConnection(\n  this.hosts, connectionWithHint,\n)) {");
  const project = await fixture(t, { ...sources, [runtime]: newer, [splash]: updated });
  const result = project.run();
  assert.equal(result.status, 0, result.stderr);
  const screen = await project.read(splash);
  assert.doesNotMatch(screen, /(?<!\r)\n/);
  assert.match(screen, /<StartupSplashLogo[\s\S]*重新打开[\s\S]*手动连接[\s\S]*<\/View>/);
  assert.match(await project.read(runtime), /await connectWebEntry[\s\S]*if \(registryHasConnection/);
});

test("legacy browsers skip URI parsing before lookup, desktop keeps the upstream invocation", async t => {
  const project = await fixture(t, legacy);
  const result = project.run();
  assert.equal(result.status, 0, result.stderr);
  const helper = await project.read(desktop);
  const guard = "  if (!getDesktopHost()) return undefined;\n";
  assert.equal(helper.replace(guard, ""), legacy[desktop]);
  assert.ok(helper.includes(guard + "  const uri = hostConnectionUri"));
  assert.equal(await project.read(probe), legacy[probe]);
  assert.match(await project.read(runtime), /await connectWebEntry/);
});

test("partial removals and missing or ambiguous startup hooks block before bootstrap writes", async t => {
  for (const [files, problem] of [
    [{...legacy, [desktop]: null}, runtime],
    [{...sources, [probe]: legacy[probe]}, probe],
    [{...legacy, [runtime]: legacy[runtime].replace(callback, "")}, runtime],
    [{...legacy, [probe]: sources[probe]}, probe],
    [{...legacy, [desktop]: "export {};"}, desktop],
    [{...sources, [runtime]: null}, runtime],
    [{...sources, [probe]: null}, probe],
    [{...legacy, [splash]: null}, splash],
    [{...sources, [probe]: "const config = {};"}, probe],
    [{...sources, [runtime]: host + host}, runtime],
    [{...legacy, [splash]: "export {};"}, splash],
    [{...sources, [splash]: sources[splash].replace("startup-splash", "error-splash")}, splash],
    [{...sources, [splash]: sources[splash].replace("<LogoShimmer />", "<View testID='startup-splash'></View>")}, splash],
  ]) {
    const project = await fixture(t, files);
    const result = project.run();
    assert.equal(result.status, 78, result.stderr);
    assert.ok(result.stderr.includes(problem), result.stderr);
    for (const [file, original] of Object.entries(files)) {
      if (original !== null) assert.equal(await project.read(file), original);
    }
  }
});

test("unexpected filesystem errors remain retryable", async t => {
  const project = await fixture(t, sources);
  await mkdir(project.path(desktop), {recursive: true});
  const result = project.run();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /EISDIR/);
  assert.equal(await project.read(runtime), host);
});
