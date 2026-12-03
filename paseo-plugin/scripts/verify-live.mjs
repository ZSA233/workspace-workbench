import { promisify } from "node:util";
const execFileAsync = promisify(execFile);
/** Opt-in integration evidence: an actual Paseo daemon loads this plugin.
 * Uses an isolated home, registry, Git repositories and loopback listener.
 * Never changes the user's installed plugin. WORKBENCH_LIVE_AGENTS=1 also
 * invokes real Codex agents against only these temporary repositories.
 */
import assert from "node:assert/strict";
import { spawn, execFileSync, execFile } from "node:child_process";
import {
  mkdtempSync,
  realpathSync,
  mkdirSync,
  chmodSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  unlinkSync,
  symlinkSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { deflateSync } from "node:zlib";
import { verifySessionRecovery } from "./verify-session-recovery.mjs";
import { verifyMcpIdentity } from "./verify-mcp-identity.mjs";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import WebSocket from "ws";
const plugin = resolve(import.meta.dirname, ".."),
  root = realpathSync(mkdtempSync("/tmp/wb-live-")),
  home = join(root, "paseo"),
  registry = join(root, "projects.json");
if (process.env.WORKBENCH_LIVE_RECOVERY === "1" && (process.env.WORKBENCH_LIVE_AGENTS === "1" || process.env.WORKBENCH_LIVE_ENVIRONMENT === "1")) throw new Error("recovery_protocol_fixture_cannot_be_combined_with_real_agent_scenarios");
mkdirSync(home);
let preparationFixture;
if (process.env.WORKBENCH_LIVE_PREPARE === "1") {
  const installed=join(root,"fake-go"), marker=join(root,"installed"), count=join(root,"install-count"), manager=join(root,"fake-mise");
  mkdirSync(join(installed,"bin"),{recursive:true});
  writeFileSync(join(installed,"bin","go"),'#!/bin/sh\necho "go version go1.99.0 test"\n',{mode:0o755});
  writeFileSync(manager,`#!/bin/sh
case "$1" in
install) echo install >> '${count}'; sleep 35; touch '${marker}';;
where) test -f '${marker}' || exit 1; echo '${installed}';;
*) exit 1;;
esac
`,{mode:0o755});
  preparationFixture={manager,count};
}
const configs = [];
const git = (path, args) =>
  execFileSync("git", ["-C", path, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
for (const project of ["a", "b"]) {
  const path = join(root, project);
  mkdirSync(path);
  for (const name of ["one", "two", "three", "extra", "go-secrets"]) {
    const repo = join(path, name);
    mkdirSync(repo);
    git(repo, ["init", "-q"]);
    git(repo, ["config", "user.name", "Workbench verification"]);
    git(repo, ["config", "user.email", "verification@example.invalid"]);
    writeFileSync(join(repo, "README"), "initial\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "initial"]);
  }
  const linked = join(path, "outer");
  mkdirSync(linked);
  git(linked, ["init", "-q"]);
  git(linked, ["config", "user.name", "Workbench verification"]);
  git(linked, ["config", "user.email", "verification@example.invalid"]);
  git(linked, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", join(path, "one"), "server"]);
  git(linked, ["commit", "-qam", "initial pointers"]);
  const orphan = join(path, "workspaces", "trees", "legacy");
  mkdirSync(orphan, { recursive: true });
  for (const id of ["one", "two", "extra"])
    git(join(path, id), ["worktree", "add", "-q", "--detach", join(orphan, id), "HEAD"]);
  mkdirSync(join(orphan, "build"));
  writeFileSync(join(orphan, "build", "artifact"), "keep me\n");
  const config = join(path, "project.json");
  configs.push(config);
  writeFileSync(
    config,
    JSON.stringify({
      schemaVersion: 1,
      project: { id: project },
      sourceRoot: path,
      stateRoot: join(path, "state"),
      workspaceRoot: join(path, "workspaces"),
      socketPath: join(path, "s.sock"),
      discovery: { mode: "manual" },
      repositories: ["one", "two", "three"].map((id) => ({ id, path: id })),
      management: { enabled: true },
      limits: { cacheTtlSeconds: 0.5 },
      ...(process.env.WORKBENCH_LIVE_ENVIRONMENT === "1" ? {cache:{scope:"project"},toolchain:{mode:"system",runtimePaths:[process.execPath],repositories:{one:{node:process.version.slice(1)}}}} : {}),
      ...(process.env.WORKBENCH_LIVE_CACHE === "1" ? { cache: { scope: 'project' } } : {}),
      ...(preparationFixture && project === "a" ? {toolchain:{mode:"mise",managerPath:preparationFixture.manager,repositories:{one:{go:"1.99"}}}} : {}),
    }),
  );
}
writeFileSync(registry, JSON.stringify({ configs }));
const listener = createServer();
await new Promise((r) => listener.listen(0, "127.0.0.1", r));
const port = listener.address().port;
await new Promise((r) => listener.close(r));
writeFileSync(
  join(home, "config.json"),
  JSON.stringify({
    version: 1,
    pluginsEnabled: true,
    daemon: { listen: `0.0.0.0:${port}`, relay: { enabled: false }, mcp: { enabled: false, injectIntoAgents: false } },
    features: { webUi: { enabled: process.env.WORKBENCH_LIVE_UI === "1",
      ...(process.env.WORKBENCH_LIVE_UI === "1" && process.env.WORKBENCH_LIVE_WEB_DIST ? {distDir:resolve(process.env.WORKBENCH_LIVE_WEB_DIST)} : {}) } },
    ...(process.env.WORKBENCH_LIVE_RECOVERY === "1" || process.env.WORKBENCH_LIVE_TOPICS === '1' || process.env.WORKBENCH_LIVE_MCP_IDENTITY === '1' || process.env.WORKBENCH_LIVE_INTEGRATION === '1' ? { agents: { providers: { codex: {
      command: [process.execPath, join(plugin, "scripts/fixtures/recovery-codex.mjs")],
      env: { WORKBENCH_RECOVERY_FIXTURE_ROOT: join(root, "recovery-codex"),
        ...(process.env.WORKBENCH_LIVE_TOPICS === '1' || process.env.WORKBENCH_LIVE_MCP_IDENTITY === '1' || process.env.WORKBENCH_LIVE_INTEGRATION === '1' ? { WORKBENCH_RECOVERY_FIXTURE_SUCCEED: '1' } : {}),
        ...(process.env.WORKBENCH_LIVE_MCP_IDENTITY === '1' ? { WORKBENCH_MCP_IDENTITY_FIXTURE: '1' } : {}) },
    } } } } : {}),
    plugins: {
      "workspace-workbench-paseo": {
        source: "directory",
        path: plugin,
        enabled: true,
      },
    },
  }),
);
for (const config of configs) {
  const value = JSON.parse(readFileSync(config, "utf8"));
  value.agent = { provider: "paseo" };
  value.review = { mode: "manual", reviewerTarget: "independent", autoFix: false };
  writeFileSync(config, JSON.stringify(value));
}
const env = {
  ...process.env,
  NODE_OPTIONS: `${process.env.NODE_OPTIONS || ""} --expose-gc`.trim(),
  PASEO_HOME: home,
  PASEO_DICTATION_ENABLED: "false",
  PASEO_VOICE_MODE_ENABLED: "false",
  WORKSPACE_WORKBENCH_PROJECT_REGISTRY: registry,
  WORKSPACE_WORKBENCH_PLUGIN_ROOT: plugin,
  WORKBENCH_TEST_HOST_DROP: "1",
};
if (process.env.WORKBENCH_LIVE_CHAT_MEDIA === '1') env.NODE_OPTIONS += ' --import=' + new URL('../tests/fixtures/native-chat-media.mjs', import.meta.url).href;
if (process.env.WORKBENCH_LIVE_SLOW_GIT === "1") {
  const bin=join(root,"git-injection");mkdirSync(bin);
  const actualGit=execFileSync("which",["git"],{encoding:"utf8"}).trim();
  writeFileSync(join(bin,"git"),`#!/bin/sh
case "$PWD" in */slow-basic/one) for arg in "$@"; do if [ "$arg" = status ]; then sleep 35; break; fi; done;; esac
exec '${actualGit}' "$@"
`,{mode:0o755});
  env.PATH=`${bin}:${env.PATH || ''}`;
}
delete env.WORKSPACE_WORKBENCH_CONFIG;
if (process.env.WORKBENCH_LIVE_CACHE === '1') {
  env.GOCACHE = join(root, 'global-go-build');
  env.GOMODCACHE = join(root, 'global-go-mod');
  env.GOTOOLCHAIN = 'local';
  mkdirSync(env.GOCACHE, { recursive: true });
  mkdirSync(env.GOMODCACHE, { recursive: true });
}
if (process.env.WORKBENCH_LIVE_RECOVERY_NO_NATIVE === "1") {
  if (process.env.WORKBENCH_LIVE_RECOVERY !== "1") throw new Error("unpatched_host_requires_recovery_fixture");
  env.NODE_OPTIONS += ` --import=${join(plugin, "scripts/fixtures/unpatched-paseo.mjs")}`;
}
const cli = process.env.PASEO_CLI || "paseo";
const daemon = spawn(
  cli,
  [
    "daemon",
    "run",
    "--home",
    home,
  ],
  { env, stdio: ["ignore", "pipe", "pipe"] },
);
let logs = "";
daemon.stdout.on("data", (b) => {
  logs = (logs + b).slice(-1000000);
});
daemon.stderr.on("data", (b) => {
  logs = (logs + b).slice(-1000000);
});
const client = new DaemonClient({
  url: `ws://127.0.0.1:${port}/ws`,
  clientId: "workbench-live-verification",
  clientType: "mcp",
  reconnect: { enabled: false },
  webSocketFactory: (url, options) =>
    new WebSocket(url, options?.protocols, { headers: options?.headers }),
});
const rpc = (config, method, params = {}) =>
  Promise.race([
    client.invokePluginRpc(
      "workspace-workbench-paseo",
      "workspace.workbench.query",
      { projectConfig: config, method, params },
    ),
    new Promise((_, reject) => {
      const t = setTimeout(() => reject(new Error("plugin RPC timeout")), 5000);
      t.unref();
    }),
  ]);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function wait(check, timeout = 60000) {
  const until = Date.now() + timeout;
  let last;
  while (Date.now() < until) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    if (daemon.exitCode !== null)
      throw new Error(`isolated daemon exited: ${daemon.exitCode}`);
    await delay(250);
  }
  throw last || new Error("live verification timed out");
}
const report = { kind: "actual-paseo-plugin", projects: 2, checks: [], root };
try {
  await wait(async () => {
    try {
      await client.connect();
      return true;
    } catch {
      return false;
    }
  });
  if (process.env.WORKBENCH_LIVE_RECOVERY === "1") await verifySessionRecovery({ client, root, wait, report,
    reload: () => execFileAsync(cli, ["plugin", "reload", "workspace-workbench-paseo", "--host", `127.0.0.1:${port}`, "--json"], { env, timeout: 120000 }),
  });
  if (process.env.WORKBENCH_LIVE_MCP_IDENTITY === '1') await verifyMcpIdentity({client,root,configs,wait,report,
    reload: () => execFileAsync(cli, ['plugin','reload','workspace-workbench-paseo','--host',`127.0.0.1:${port}`,'--json'], {env,timeout:120000}),
  });
  const health = [];
  // Exercise the new RPC boundaries in the real host without invoking a model.
  for (const [method, input] of [
    ["workspace.workbench.session", { workspaceId: "missing", action: "status" }],
    ["workspace.workbench.coordinator-review", { workspaceId: "missing", sessionId: "missing", assignmentId: "missing", round: 1, action: "read", token: "invalid-test-token" }],
  ]) {
    await assert.rejects(client.invokePluginRpc("workspace-workbench-paseo", method, { projectConfig: configs[0], ...input }), /workspace_session_missing|review_caller_context_invalid/);
  }
  report.checks.push("session and coordinator review RPC authorization boundaries");
  if (process.env.WORKBENCH_EXPERIMENTAL_INTEGRATION !== '1') {
    const capability = await client.invokePluginRpc('workspace-workbench-paseo', 'workspace.workbench.integration', { projectConfig: configs[0], action: 'capabilities' });
    assert.equal(capability.ok, true); assert.equal(capability.result.enabled, false);
    const denied = await client.invokePluginRpc('workspace-workbench-paseo', 'workspace.workbench.integration', { projectConfig: configs[0], action: 'start' });
    assert.equal(denied.ok, false); assert.equal(denied.error.code, 'integration_disabled');
    assert.equal(existsSync(join(resolve(configs[0], '..'), 'state', 'experimental-integrations')), false);
    report.checks.push('default-off integration rejects writes without creating experimental state; all original live flows remain enabled');
  }
  for (const config of configs)
    health.push(
      await wait(async () => {
        const r = await rpc(config, "observer.health");
        return r.ok && r.result.implementation === "node" ? r : null;
      }),
    );
  for (const response of health) {
    const timing = response.result.timing;
    assert.equal(timing.observationTimeoutSeconds, timing.gitTimeoutSeconds + 5);
    assert.equal(timing.bridgeTimeoutMs, timing.observationTimeoutMs + 2_000);
    assert.equal(
      timing.clientRefreshTimeoutMs,
      timing.bridgeTimeoutMs + 1_000,
    );
    assert.equal(typeof response.result.instanceId, "string");
    assert.equal(response.result.instanceId, response.result.process.instanceId);
  }
  const pluginStatus = await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.backend.status", { projectConfig: configs[0] });
  assert.equal(pluginStatus.hostTransport.state, "connected");
  assert.ok(pluginStatus.rpcMetrics.methods["workspace.workbench.query:observer.health"].count >= 1);
  assert.ok(pluginStatus.rpcMetrics.memory.rss > 0);
  const gatewayStatus = await wait(async () => {
    const status = await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.mcp.status", {});
    return status.state === "ready" ? status : null;
  });
  assert.equal(gatewayStatus.transport, "http");
  assert.equal(gatewayStatus.scope, "plugin-generation");
  assert.equal(gatewayStatus.state, "ready");
  const gatewayState = JSON.parse(readFileSync(join(home, "workspace-workbench", "gateway.json"), "utf8"));
  const gatewayUrl = `http://127.0.0.1:${gatewayState.port}/mcp`;
  if (process.env.WORKBENCH_EXPERIMENTAL_INTEGRATION !== '1') {
    const response = await fetch(gatewayUrl, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Workbench-Gateway-Key': gatewayState.key }, body: JSON.stringify({ jsonrpc: '2.0', id: 'integration-off-catalog', method: 'tools/list' }) });
    const catalog = await response.json(); assert.ok(catalog.result.tools.every(t => t.name !== 'workbench_workspace_integrate'));
    report.checks.push('actual default-off HTTP MCP catalog contains no experimental merge tool');
  }
  const mcpHeaders = { "content-type": "application/json", "X-Workbench-Gateway-Key": gatewayState.key,
    "X-Workbench-Project": configs[0], "X-Workbench-Role": "interactive" };
  const mcpCall = async (id, name, args) => {
    const response = await fetch(gatewayUrl, { method: "POST", headers: mcpHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }) });
    const body = await response.json();
    if (response.status !== 200 || body.error) throw new Error(`MCP HTTP call failed: ${response.status} ${JSON.stringify(body.error)}`);
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(body.result.isError, false, JSON.stringify(payload));
    return payload;
  };
  const mcpBeforeReload = await mcpCall("mcp-before-reload", "workbench_workspace_create", {
    name: "mcp-before-reload", repositories: ["two"], baseRefs: {},
  });
  assert.equal(mcpBeforeReload.ok, true);
  assert.match(mcpBeforeReload.operationId, /^workbench-create-/);
  report.checks.push("real MCP HTTP routed a Git Workspace create through the actual Paseo plugin");
  report.checks.push("plugin generation starts one stable HTTP MCP gateway before the first Agent request");
  report.checks.push("plugin status distinguishes host API transport, per-method RPC counts and plugin-process memory");
  assert.notEqual(health[0].result.process.pid, health[1].result.process.pid);
  for (let i = 0; i < 5; i++) {
    await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.test.host-fault", { action: "drop" });
    await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.test.host-fault", { action: "probe" });
  }
  const pluginConnections = () => logs.split("\n").flatMap(line => {
    try { const value=JSON.parse(line);return value.msg==="Client connected via hello"&&String(value.clientId||"").startsWith("workbench-plugin-")?[value]:[]; }catch{return [];}
  });
  // Host-wide connection counts depend on the installed Paseo version. Check
  // growth across the measured interval and the plugin's own session identity.
  const connectionBaseline=pluginConnections().at(-1);
  assert.ok(connectionBaseline);
  const connectionCountBaseline=pluginConnections().length;
  const initialPluginHeap = (await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.test.host-fault", { action: "gc" })).heapUsed;
  for (let i = 0; i < 100; i++) {
    const dropped = await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.test.host-fault", { action: "drop" });
    assert.equal(dropped.ok, true);
    const recovered = await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.test.host-fault", { action: "probe" });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.state, "connected");
  }
  const recoveredHost = await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.backend.status", { projectConfig: configs[0] });
  // Newer SDKs can reconnect before HostConnection.api() observes the loss.
  // Its diagnostic counter only counts explicit connect() attempts. Prove all
  // 100 recoveries using the actual daemon's accepted hello connections.
  assert.equal(recoveredHost.hostTransport.state, "connected");
  assert.equal(recoveredHost.hostTransport.active, 0);
  const recoveredPluginHeap = (await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.test.host-fault", { action: "gc" })).heapUsed;
  const retainedPluginHeapIncrease = recoveredPluginHeap - initialPluginHeap;
  assert.ok(retainedPluginHeapIncrease <= 20 * 1024 * 1024, `plugin heap grew by ${retainedPluginHeapIncrease} bytes after 100 reconnects`);
  const hostConnections = await wait(async()=>{const connections=pluginConnections();return connections.length>=connectionCountBaseline+100?connections:null;});
  assert.ok(hostConnections.length > 0 && hostConnections.at(-1).resumed === true, "injected reconnects must reuse the host session");
  assert.ok(hostConnections.at(-1).totalSessions <= connectionBaseline.totalSessions, "injected reconnects accumulated host sessions");
  assert.equal(hostConnections.at(-1).sessionId,connectionBaseline.sessionId,"plugin reconnect changed session identity");
  assert.equal((await rpc(configs[0], "observer.health")).result.process.pid, health[0].result.process.pid);
  report.hostConnection = { ...recoveredHost.hostTransport, hostSessions: hostConnections.at(-1).totalSessions, warmupReconnects: 5, measuredReconnects: 100, retainedPluginHeapIncrease };
  report.checks.push("plugin-owned host API connection recovered from 100 injected transport closes without plugin or backend reload");
  report.checks.push("after connection warmup, 100 plugin-child reconnects retained less than 20 MB after GC");
  report.checks.push(
    "actual plugin loaded; separate Node backend PIDs for two projects",
  );
  report.checks.push("actual worker health exposes the shared observation timing and instance identity");
  const directCreate = await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.workspace-create", {
    projectConfig: configs[0], requestId: "direct-live-create", name: "direct-live-create", repositories: ["one"], baseRefs: {},
  });
  assert.equal(directCreate.ok, true, JSON.stringify(directCreate));
  assert.equal(directCreate.operationId, "direct-live-create");
  const directStatus = await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.workspace-operation-status", {
    projectConfig: configs[0], operationId: "direct-live-create",
  });
  assert.equal(directStatus.ok, true, JSON.stringify(directStatus));
  assert.equal(directStatus.workspaceId, directCreate.workspaceId);
  await rpc(configs[0], "workspace.remove", { workspaceId: directCreate.workspaceId });
  await rpc(configs[0], "workspace.cleanup", { workspaceId: directCreate.workspaceId, confirm: true });
  report.checks.push("direct Workspace create/status RPC completed without Agent context or handoff");
  const dirtyCreate = await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.workspace-create", {
    projectConfig: configs[0], requestId: "data-loss-confirmation-live", name: "data-loss-confirmation-live", repositories: ["one"], baseRefs: {},
  });
  assert.equal(dirtyCreate.ok, true, JSON.stringify(dirtyCreate));
  const dirtyDetail = await rpc(configs[0], "workspace.detail", { workspaceId: dirtyCreate.workspaceId });
  const dirtyTree = dirtyDetail.result.workspace.treePath;
  const dirtyRepo = join(dirtyTree, "one");
  const recordedBranch = dirtyDetail.result.repositories.find(item => item.repositoryId === "one" || item.id === "one").branch;
  const currentBranch = `release/live-delete-${dirtyCreate.workspaceId}`;
  git(join(root, "a", "one"), ["branch", currentBranch]);
  git(dirtyRepo, ["checkout", "-q", currentBranch]);
  writeFileSync(join(dirtyRepo, ".gitignore"), ".cache/\n");
  mkdirSync(join(dirtyRepo, ".cache"));
  writeFileSync(join(dirtyRepo, ".cache", "ignored.bin"), "ignored\n");
  writeFileSync(join(dirtyRepo, "untracked.txt"), "discard only after confirmation\n");
  writeFileSync(join(dirtyTree, "extra.txt"), "workspace-level extra\n");
  const readOnlyModuleDir = join(dirtyTree, "build/server-go-mod-cache/go1.26.8/cloud.google.com/go/compute/metadata@v0.9.0");
  mkdirSync(readOnlyModuleDir, { recursive: true });
  const readOnlyModuleFile = join(readOnlyModuleDir, "CHANGES.md");
  writeFileSync(readOnlyModuleFile, "read-only module cache entry\n");
  chmodSync(readOnlyModuleFile, 0o444);
  chmodSync(readOnlyModuleDir, 0o555);
  const outsideWorkspace = join(root, "outside-workspace-target");
  mkdirSync(outsideWorkspace);
  writeFileSync(join(outsideWorkspace, "keep.txt"), "outside\n");
  symlinkSync(outsideWorkspace, join(dirtyTree, "outside-link"));
  const externalCache = join(root, "a", "state", "cache", "keep.bin");
  mkdirSync(join(root, "a", "state", "cache"), { recursive: true });
  writeFileSync(externalCache, "external cache\n");
  const head = git(dirtyRepo, ["rev-parse", "HEAD"]);
  await rpc(configs[0], "workspace.remove", { workspaceId: dirtyCreate.workspaceId });
  const dirtyDeletePreview = await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.lifecycle", {
    projectConfig: configs[0], workspaceId: dirtyCreate.workspaceId, action: "delete", confirm: false,
  });
  assert.equal(dirtyDeletePreview.ok, true, JSON.stringify(dirtyDeletePreview));
  assert.equal(dirtyDeletePreview.result.canDelete, true);
  assert.equal(dirtyDeletePreview.result.gitIdentityWarnings[0].currentBranch, currentBranch);
  const deniedDirtyDelete = await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.lifecycle", {
    projectConfig: configs[0], workspaceId: dirtyCreate.workspaceId, action: "delete", confirm: true,
  });
  assert.equal(deniedDirtyDelete.ok, false);
  assert.equal(deniedDirtyDelete.error.code, "workspace_data_loss_confirmation_required");
  assert.equal(deniedDirtyDelete.result.requiresDataLossConfirmation, true);
  assert.equal(existsSync(dirtyTree), true);
  const confirmedDirtyDelete = await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.lifecycle", {
    projectConfig: configs[0], workspaceId: dirtyCreate.workspaceId, action: "delete", confirm: true, confirmDataLoss: true,
  });
  assert.equal(confirmedDirtyDelete.ok, true, JSON.stringify(confirmedDirtyDelete));
  assert.equal(confirmedDirtyDelete.result.deleted, true);
  assert.equal(confirmedDirtyDelete.result.gitIdentityWarnings[0].code, "worktree_branch_changed");
  assert.equal(confirmedDirtyDelete.result.gitIdentityWarnings[0].recordedBranch, recordedBranch);
  assert.equal(confirmedDirtyDelete.result.gitIdentityWarnings[0].currentBranch, currentBranch);
  assert.equal(existsSync(dirtyTree), false);
  assert.equal(existsSync(readOnlyModuleFile), false);
  assert.equal(readFileSync(join(outsideWorkspace, "keep.txt"), "utf8"), "outside\n");
  assert.equal(readFileSync(externalCache, "utf8"), "external cache\n");
  assert.equal(git(join(root, "a", "one"), ["rev-parse", `refs/heads/${currentBranch}`]), head);
  assert.equal(git(join(root, "a", "one"), ["show-ref", "--verify", "--hash", `refs/heads/${recordedBranch}`]).length > 0, true);
  report.checks.push("actual lifecycle RPC required confirmDataLoss for dirty, ignored and extra worktree contents; branch drift was a warning, read-only module-cache directories were removed, and outside data/cache/branches were preserved");
  const created = await rpc(configs[0], "workspace.create", {
    name: "sample",
    repositories: ["one"],
  });
  assert.equal(created.ok, true, JSON.stringify(created));
  if (preparationFixture) {
    const input={action:"start",workspaceId:"sample",repositories:["one"],requestId:"live-long-prepare"};
    const started=Date.now(), accepted=await rpc(configs[0],"workspace.prepare.task",input);
    assert.equal(accepted.ok,true,JSON.stringify(accepted));
    assert.ok(Date.now()-started<2000,"preparation acceptance exceeds control budget");
    const duplicate=await rpc(configs[0],"workspace.prepare.task",input);
    assert.equal(duplicate.result.operationId,accepted.result.operationId);
    let state=accepted;
    while(Date.now()-started<60000 && ["queued","running"].includes(state.result.state)) {
      await new Promise(resolve=>setTimeout(resolve,1000));
      state=await rpc(configs[0],"workspace.prepare.task",{action:"status",operationId:accepted.result.operationId});
      assert.equal(state.ok,true,JSON.stringify(state));
    }
    assert.equal(state.result.state,"ready",JSON.stringify(state));
    assert.equal(readFileSync(preparationFixture.count,"utf8").trim(),"install");
    report.checks.push("actual host preparation task exceeded 30 seconds, accepted within 2 seconds, and duplicate start installed only once");
  }
  if (process.env.WORKBENCH_LIVE_SLOW_GIT === "1") {
    const createdSlow=await rpc(configs[0],"workspace.create",{name:"slow-basic",repositories:["one","two"]});assert.equal(createdSlow.ok,true,JSON.stringify(createdSlow));
    const slowInput={workspaceId:"slow-basic",repoPath:"one",summaryOnly:true,requestId:"slow-basic-one"};
    const slow=await rpc(configs[0],"observer.refresh",slowInput);assert.equal(slow.ok,true,JSON.stringify(slow));
    const fastStarted=Date.now();let fast=await rpc(configs[0],"observer.refresh",{...slowInput,repoPath:"two",requestId:"fast-basic-two"});
    while(fast.ok && ["queued","running"].includes(fast.result.state) && Date.now()-fastStarted<5000){await new Promise(resolve=>setTimeout(resolve,100));fast=await rpc(configs[0],"observer.refresh",{action:"status",taskId:fast.result.taskId,requestId:"fast-basic-two"});}
    assert.equal(fast.ok,true,JSON.stringify(fast));assert.equal(fast.result.state,"ready",JSON.stringify(fast));assert.equal(fast.result.result.regions.summary.state,"ready");assert.ok(Date.now()-fastStarted<5000);
    let slowState=slow;
    while(slowState.ok && ["queued","running"].includes(slowState.result.state) && Date.now()-fastStarted<40000){await new Promise(resolve=>setTimeout(resolve,1000));slowState=await rpc(configs[0],"observer.refresh",{action:"status",taskId:slow.result.taskId,requestId:"slow-basic-one"});}
    assert.equal(slowState.ok,true,JSON.stringify(slowState));assert.ok(["failed","cancelled"].includes(slowState.result.state)||slowState.result.result?.regions?.summary?.state === "failed",JSON.stringify(slowState));
    report.checks.push("actual host: a status command delayed beyond 30 seconds did not block another repository's basic state (under 5 seconds); the slow task reported a terminal failure");
  }
  const hook = join(root, "a/three/.git/hooks/post-checkout");
  writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const params = {
    workspaceId: "sample",
    repositories: ["two", "three"],
    baseRefs: { two: "HEAD", three: "HEAD" },
  };
  const failed = await rpc(configs[0], "workspace.addRepositories", params);
  assert.equal(failed.ok, false);
  const recordPath = join(root, "a/workspaces/records/sample.json");
  assert.equal(
    JSON.parse(readFileSync(recordPath, "utf8")).repositories.length,
    2,
  );
  unlinkSync(hook);
  const added = await rpc(configs[0], "workspace.addRepositories", params);
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(added.result.repositories.length, 3);
  assert.equal(added.result.id, created.result.id);
  assert.equal(added.result.createdAt, created.result.createdAt);
  const repeated = await rpc(configs[0], "workspace.addRepositories", params);
  assert.equal(repeated.ok,true,JSON.stringify(repeated));
  assert.equal(repeated.result.repositories.length, 3);
  if (repeated.result.preparationOperationId) {
    const operationId=repeated.result.preparationOperationId;
    let preparation=await rpc(configs[0],"workspace.prepare.task",{action:"status",operationId});
    const until=Date.now()+30000;
    while(preparation.ok && ["queued","running"].includes(preparation.result.state) && Date.now()<until){await new Promise(resolve=>setTimeout(resolve,100));preparation=await rpc(configs[0],"workspace.prepare.task",{action:"status",operationId});}
    assert.equal(preparation.ok,true,JSON.stringify(preparation));assert.equal(preparation.result.state,"ready",JSON.stringify(preparation));
  }
  report.checks.push(
    "real post-checkout hook failure retained partial addition; retry and idempotency preserved ID/history",
  );
  const runtime = await rpc(configs[0], "workspace.runtime", {
    workspaceId: "sample",
  });
  assert.equal(runtime.ok, true, JSON.stringify(runtime));
  assert.equal(runtime.result.repositories.length, 3);
  report.checks.push("new repositories present in subsequent handoff runtime");
  const publicQueries = [
    ["workspace.list", {}],
    ["workspace.detail", { workspaceId: "sample" }],
    ["workspace.identify", { directory: created.result.treePath }],
    ["workspace.runtime", { workspaceId: "sample" }],
    ["repository.graph", { workspaceId: "sample", repositoryId: "one", historyMode: "full" }],
    ["repository.changes", { workspaceId: "sample", repositoryId: "one", scope: "working" }],
    ["review-set.compare", { workspaceIds: ["sample"] }],
    ["review-set.brief", { workspaceIds: ["sample"] }],
  ];
  for (const [method, params] of publicQueries) {
    const result = await rpc(configs[0], method, params);
    assert.equal(result.ok, true, JSON.stringify(result));
    if (method === "workspace.identify") assert.equal(result.result.matched, true, method);
    else assert.equal(result.result.schemaVersion, "workspace.workbench/v1", method);
  }
  report.checks.push("eight public panel RPCs returned Node protocol payloads on the same real repositories");
  const branchGraphQuery = {
    workspaceId: "sample",
    repositoryId: "one",
    historyMode: "branch",
    maxCommits: 50,
  };
  const branchChangesQuery = {
    workspaceId: "sample",
    repositoryId: "one",
    scope: "branch",
  };
  assert.equal((await rpc(configs[0], "repository.graph", branchGraphQuery)).result.observation.state, "ready");
  assert.equal((await rpc(configs[0], "repository.changes", branchChangesQuery)).result.observation.state, "ready");
  // Keep this above the configured TTL even when the daemon is busy starting
  // both project workers and servicing the compatibility probes.
  await delay(3500);
  await rpc(configs[0], "workspace.detail", { workspaceId: "sample", force: true });
  const staleGraph = await rpc(configs[0], "repository.graph", branchGraphQuery);
  const staleChanges = await rpc(configs[0], "repository.changes", branchChangesQuery);
  for (const response of [staleGraph, staleChanges]) {
    assert.equal(response.ok, true, JSON.stringify(response));
    assert.equal(response.result.observation.state, "ready", JSON.stringify(response));
    assert.equal(response.result.observation.cacheState, "refreshing", JSON.stringify(response));
    assert.equal(response.result.cache.refreshing, true, JSON.stringify(response));
  }
  report.checks.push("actual public Graph/Changes RPC keeps ready semantics during stale cache refresh");
  if (process.env.WORKBENCH_LIVE_ENVIRONMENT === "1") {
    const created=[];
    for(const name of ["environment-one","environment-two"]){
      const response=await rpc(configs[0],"workspace.create",{name,repositories:["one"]});assert.equal(response.ok,true);created.push(response.result);
      const task=await rpc(configs[0],"workspace.prepare.task",{action:"start",workspaceId:response.result.id,repositories:["one"],requestId:`prepare-${name}`});assert.equal(task.ok,true);
      await wait(async()=>{const result=await rpc(configs[0],"workspace.prepare.task",{action:"status",operationId:task.result.operationId});if(["failed","interrupted"].includes(result.result?.state))throw Error("environment_preparation_failed");return result.result?.state==="ready";},30000);
    }
    const cwd=created[0].repositories[0].worktreePath,other=created[1].repositories[0].worktreePath;
    const proof=join(cwd,"environment-proof.json");
    const probe=`const fs=require('node:fs'),cp=require('node:child_process');
const inspect="JSON.stringify({version:process.version,executable:process.execPath,cwd:process.cwd(),cache:process.env.NPM_CONFIG_CACHE,descriptor:process.env.WORKBENCH_ENVIRONMENT_FILE})";
const collect=cwd=>JSON.parse(cp.execFileSync('node',['-p',inspect],{cwd,encoding:'utf8'}));
fs.writeFileSync(${JSON.stringify(proof)},JSON.stringify({first:collect(process.cwd()),second:collect(${JSON.stringify(other)})}));`;
    writeFileSync(join(cwd,"environment-probe.cjs"),probe);
    const catalog=await client.listProviderModels("codex",{cwd});
    const model=process.env.WORKBENCH_LIVE_MODEL || catalog.models.find(item=>item.isDefault && item.isSelectable!==false)?.id || catalog.models.find(item=>item.isSelectable!==false)?.id;
    if(!model)throw Error("live_environment_model_unavailable");
    const agent=await client.createAgent({config:{provider:"codex",model,cwd,modeId:"auto",featureValues:{plan_mode:false}},initialPrompt:"Run `node environment-probe.cjs` once in this working directory. This isolated read-only runtime probe writes its own JSON evidence file. Do not edit the script or change environment variables. Report success or the exact error; do not repair the environment."});
    try {
      await wait(()=>existsSync(proof),180000);
      const evidence=JSON.parse(readFileSync(proof,"utf8"));
      assert.equal(evidence.first.version,process.version);assert.equal(evidence.second.version,process.version);
      assert.equal(evidence.first.cache,evidence.second.cache);assert.ok(evidence.first.cache);
      assert.equal(realpathSync(evidence.second.cwd),realpathSync(other));
      const snapshot=JSON.parse(readFileSync(evidence.first.descriptor,"utf8"));
      assert.ok(snapshot.snapshotId);assert.ok(snapshot.binding.defaultKeys.includes("NPM_CONFIG_CACHE"));
      const timeline=await client.fetchAgentTimeline(agent.id,{limit:100});
      assert.ok(timeline.entries.some(entry=>entry.item.type==="tool_call" && JSON.stringify(entry.item).includes("environment-probe.cjs")));
      report.environmentEvidence={agentId:agent.id,model,...evidence,snapshotId:snapshot.snapshotId};
      report.checks.push("actual Agent shell used the prepared Node and one project cache across two Workspace directories, with an immutable injection receipt");
    }finally{await client.archiveAgent(agent.id).catch(()=>{});}
  }
  if (process.env.WORKBENCH_LIVE_AGENTS === "1") {
    const cwd = resolve(configs[0], "..");
    // Original sources are deliberately untracked: only the frozen bundle
    // makes them available inside the newly created worker worktree.
    writeFileSync(join(cwd, "one", "bundle-spec.md"), "# Original requirement\nThe required button color is BLUE. The coordinator's RED assumption is unconfirmed and conflicts with this document. Inspect the blue reference image, report the conflict and source evidence, and do not edit files.\n");
    const crc = data => { let value = 0xffffffff; for (const byte of data) { value ^= byte; for (let n = 0; n < 8; n++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0); } return (value ^ 0xffffffff) >>> 0; };
    const pngChunk = (name, data) => { const type = Buffer.from(name), size = Buffer.alloc(4), checksum = Buffer.alloc(4); size.writeUInt32BE(data.length); checksum.writeUInt32BE(crc(Buffer.concat([type, data]))); return Buffer.concat([size, type, data, checksum]); };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(64, 0); ihdr.writeUInt32BE(64, 4); ihdr[8] = 8; ihdr[9] = 2;
    const pixels = Buffer.alloc(64 * (1 + 64 * 3)); for (let row = 0; row < 64; row++) for (let col = 0; col < 64; col++) pixels[row * 193 + 1 + col * 3 + 2] = 255;
    writeFileSync(join(cwd, "one", "bundle-image.png"), Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(pixels)), pngChunk("IEND", Buffer.alloc(0))]));
    const catalog = await client.listProviderModels("codex", { cwd });
    const model = process.env.WORKBENCH_LIVE_MODEL || catalog.models.find(item => item.isDefault && item.isSelectable !== false)?.id || catalog.models.find(item => item.isSelectable !== false)?.id;
    if (!model) throw new Error("live_codex_model_unavailable");
    const parent = await client.createAgent({ config: { provider: "codex", model, cwd, modeId: "auto", featureValues: { plan_mode: false },
      toolPolicy: { preapproved: ["workbench_workspace_preview", "workbench_workspace_execute", "workbench_workspace_status", "workbench_review_read", "workbench_review_result", "workbench_handoff_read", "workbench_handoff_search", "workbench_handoff_asset"].map(tool => ({ kind: "mcp", server: "workspace-workbench", tool })) } },
      initialPrompt: "Use Workspace Workbench MCP to delegate an approved inspection to a new isolated Workspace named coordinator-smoke, repository one. Required original references: REQ (repositoryId one, path bundle-spec.md), IMG (repositoryId one, path bundle-image.png). Record the deliberately unconfirmed coordinator assumption 'the button is RED' in handoff.context.assumptions. The worker must read the originals from the frozen bundle, fetch the image with workbench_handoff_asset, and explicitly report any conflict between the assumption, original requirement and image. No file changes. Completion should report ready_for_review with materialsVersion and source evidence. Preview then execute using a stable requestId. When assigned a review, read the handoff materials and submit a structured review result. Identifying the conflict completes this inspection; no implementation or user clarification is needed for this inspection-only task." });
    report.modelEvidence = { model, coordinatorAgentId: parent.id, status: "running" };
    const review = await wait(async () => {
      const bindingPath = join(cwd, "state", "agent-bindings.json");
      if (!existsSync(bindingPath)) return false;
      const binding = JSON.parse(readFileSync(bindingPath, "utf8")).bindings.find(item => item.requestedByAgentId === parent.id || item.parentAgentId === parent.id);
      if (!binding) return false;
      const response = await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.agent-review.session", { projectConfig: configs[0], workspaceId: binding.workspaceId });
      if (["failed", "blocked"].includes(response.session?.status)) throw new Error(`live_review_${response.session.status}:${response.session.lastError?.code || "result"}`);
      return response.session?.status === "approved" ? response.session : false;
    }, 180_000);
    const timeline = await client.fetchAgentTimeline(parent.id, { limit: 100 });
    const executeEntry = timeline.entries.find(entry => entry.item.type === "tool_call" && JSON.stringify(entry.item).includes("workbench_workspace_execute"));
    if (!executeEntry?.turnId) throw new Error("live_handoff_turn_unavailable");
    assert.notEqual(executeEntry.turnId, review.reviewerTurnId, "Coordinator must finish the handoff turn before reviewing");
    assert.ok(review.materials, "Review must bind the execution materials version");
    const manifest = JSON.parse(readFileSync(join(cwd, "state", "handoff-bundles", review.materials.id, String(review.materials.version), "manifest.json"), "utf8"));
    assert.ok(manifest.conversation.messages > 0, "The actual host must export public conversation messages");
    const workerTimeline = await client.fetchAgentTimeline(review.executionAgentId, { limit: 100 });
    assert.ok(workerTimeline.entries.some(entry => entry.item.type === "tool_call" && entry.item.status === "completed" && entry.item.name.includes("workbench_handoff_asset")), "Worker must actually fetch the reference image");
    const reportText = JSON.stringify(review.events.filter(event => event.kind === "ready_for_review"));
    assert.match(reportText, /blue|蓝/i); assert.match(reportText, /red|红/i);
    report.modelEvidence = { ...report.modelEvidence, status: "passed", handoffTurnId: executeEntry.turnId, reviewTurnId: review.reviewerTurnId, workspaceId: review.workspaceId };
    report.checks.push("real Codex delegated inspection, ended the handoff turn, and approved in a later coordinator review turn");
    report.checks.push("worker retrieved frozen originals and image, identified conflicting coordinator assumption, and reported the materials version");
  }
  const removed = await rpc(configs[0], "workspace.remove", { workspaceId: "sample" });
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.equal(removed.result.state, "removed");
  const restored = await rpc(configs[0], "workspace.restore", { workspaceId: "sample" });
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.equal(restored.result.state, "active");
  report.checks.push("panel RPC remove/restore retained the same workspace and worktrees");
  await execFileAsync(
    cli,
    [
      "plugin",
      "reload",
      "workspace-workbench-paseo",
      "--host",
      `127.0.0.1:${port}`,
      "--json",
    ],
    { env, timeout: 120000, stdio: ["ignore", "pipe", "pipe"] },
  );
  const gatewayAfterReload = await wait(() => {
    const state = JSON.parse(readFileSync(join(home, "workspace-workbench", "gateway.json"), "utf8"));
    return state.generation !== gatewayState.generation ? state : null;
  });
  const mcpAfterReload = await wait(() => mcpCall("mcp-after-reload", "workbench_workspace_create", {
    name: "mcp-after-reload", repositories: ["three"], baseRefs: {},
  }));
  assert.equal(mcpAfterReload.ok, true);
  assert.equal(gatewayAfterReload.port, gatewayState.port);
  assert.equal(gatewayAfterReload.key, gatewayState.key);
  assert.notEqual(gatewayAfterReload.generation, gatewayState.generation);
  for (const workspaceId of [mcpBeforeReload.workspaceId, mcpAfterReload.workspaceId]) {
    await rpc(configs[0], "workspace.remove", { workspaceId });
    await rpc(configs[0], "workspace.cleanup", { workspaceId, confirm: true });
  }
  report.checks.push("the original MCP URL and headers worked after actual plugin reload without recreating an Agent");
  const next = [];
  for (let i = 0; i < configs.length; i++)
    next.push(
      await wait(async () => {
        const r = await rpc(configs[i], "observer.health");
        return r.ok && r.result.process.pid !== health[i].result.process.pid
          ? r
          : null;
      }),
    );
  for (const old of health)
    assert.throws(() => process.kill(old.result.process.pid, 0));
  assert.equal(
    (await rpc(configs[0], "workspace.runtime", { workspaceId: "sample" }))
      .result.repositories.length,
    3,
  );
  report.checks.push(
    "actual plugin reload retired both old workers, started replacements, and retained workspace records",
  );
  process.kill(next[1].result.process.pid, "SIGKILL");
  await delay(200);
  const recovered = await wait(async () => {
    const r = await rpc(configs[1], "observer.health");
    return r.ok && r.result.process.pid !== next[1].result.process.pid
      ? r
      : null;
  });
  report.checks.push(
    "actual plugin request recovered a crashed project backend",
  );
  if (process.env.WORKBENCH_LIVE_UI === "1") {
    console.log(JSON.stringify({ kind: "ui-ready", url: `http://127.0.0.1:${port}`, project: resolve(configs[0], ".."), continueFile: join(root, "continue"),
      ...(process.env.WORKBENCH_LIVE_TOPICS === '1' ? { topicsFixtureRoot: join(root, 'recovery-codex') } : {}) }));
    await wait(() => existsSync(join(root, "continue")), 600_000);
  }
  await execFileAsync(
    cli,
    [
      "plugin",
      "disable",
      "workspace-workbench-paseo",
      "--host",
      `127.0.0.1:${port}`,
      "--json",
    ],
    { env, timeout: 60000, stdio: ["ignore", "pipe", "pipe"] },
  );
  await wait(() =>
    configs.every(
      (config) => !existsSync(join(resolve(config, ".."), "s.sock")),
    ),
  );
  for (const pid of [next[0].result.process.pid, recovered.result.process.pid])
    assert.throws(() => process.kill(pid, 0));
  report.checks.push(
    "actual plugin unload exited workers and reclaimed sockets",
  );
  report.ok = true;
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  writeFileSync(join(root, "daemon-verification.log"), logs, { mode: 0o600 });
  console.error(
    JSON.stringify(
      {
        ...report,
        ok: false,
        error: error.message,
        logPath: join(root, "daemon-verification.log"),
      },
      null,
      2,
    ),
  );
  process.exitCode = 1;
} finally {
  await client.close().catch(() => {});
  try {
    await execFileAsync(
      cli,
      ["daemon", "stop", "--home", home, "--timeout", "5", "--json"],
      { env, timeout: 10000, stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch {}
  daemon.kill("SIGTERM");
  await Promise.race([new Promise((r) => daemon.once("exit", r)), delay(5000)]);
  if (daemon.exitCode === null && !daemon.signalCode) daemon.kill("SIGKILL");
  if (process.env.WORKBENCH_VERIFY_OUTPUT) {
    mkdirSync(process.env.WORKBENCH_VERIFY_OUTPUT, { recursive: true });
    writeFileSync(join(process.env.WORKBENCH_VERIFY_OUTPUT, "paseo-daemon.log"), logs);
  }
  if (report.ok) rmSync(root, { recursive: true, force: true });
}
