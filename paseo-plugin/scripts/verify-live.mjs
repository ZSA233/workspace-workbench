import { promisify } from "node:util";
import { withoutSessionTools } from "../server/project-command-path.ts";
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
import {verifyHostCodexRetry} from "./verify-host-codex-retry.mjs";
import { verifyMcpIdentity } from "./verify-mcp-identity.mjs";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import WebSocket from "ws";
const verifyHostReads = process.env.WORKBENCH_LIVE_HOST_READS === "1";
const fixtureSuccess = verifyHostReads || process.env.WORKBENCH_LIVE_TOPICS === '1'
  || process.env.WORKBENCH_LIVE_MCP_IDENTITY === '1' || process.env.WORKBENCH_LIVE_INTEGRATION === '1';
const webEnabled = verifyHostReads || process.env.WORKBENCH_LIVE_UI === "1";
const plugin = resolve(process.env.WORKBENCH_LIVE_PLUGIN_ROOT || resolve(import.meta.dirname, "..")),
  root = realpathSync(mkdtempSync("/tmp/wb-live-")),
  home = join(root, "paseo"),
  registry = join(root, "projects.json");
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
    daemon: { listen: `127.0.0.1:${port}`, relay: { enabled: false }, mcp: { enabled: false, injectIntoAgents: false } },
    features: { webUi: { enabled: webEnabled,
      ...(webEnabled && process.env.WORKBENCH_LIVE_WEB_DIST ? {distDir:resolve(process.env.WORKBENCH_LIVE_WEB_DIST)} : {}) } },
    ...(process.env.WORKBENCH_LIVE_CODEX_RETRY === "1" || fixtureSuccess ? { agents: { metadataGeneration:{providers:[{provider:'workbench-isolated-unavailable'}]}, providers: { codex: {
      command: [process.execPath, join(plugin, "scripts/fixtures/codex-protocol.mjs")],
      env: { WORKBENCH_PROTOCOL_FIXTURE_ROOT: join(root, "codex-protocol"),
        ...(fixtureSuccess ? { WORKBENCH_PROTOCOL_FIXTURE_SUCCEED: '1' } : {}),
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

  writeFileSync(config, JSON.stringify(value));
}
if(process.env.WORKBENCH_LIVE_USAGE==='1'){
  const {UsageStore}=await import('../server/usage/store.ts');
  const store=new UsageStore(join(home,'workbench','usage.sqlite'));
  const id='codex:demo';
  store.sessions([{id,project:configs[0],workspace:'main',wid:'main',name:'Main workspace',agents:['example'],provider:'codex'}]);
  store.stage(id,Array.from({length:96},(_,i)=>({at:Date.now()-i*3600000,model:i%3?'gpt-demo':'gpt-example',vendor:'OpenAI',input:100000+(17*i%37)*10000,output:7000,read:30000,write:null,reason:5000})));
  const today=new Date();today.setHours(0,0,0,0);
  store.stage(id,[2400000,4700000,1600000].map((input,i)=>({at:+today-(6-i)*86400000+3600000,model:'gpt-mini',vendor:'OpenAI',input,output:Math.round(input*.15),read:null,write:null,reason:null})));
  store.commit(id,{format:2},true);
  const secondary='codex:unrelated';
  store.sessions([{id:secondary,project:configs[1],workspace:'main',wid:'main',name:'Main workspace',agents:[],provider:'codex'}]);
  store.stage(secondary,[{at:Date.now()-3600000,model:'gpt-other',vendor:'OpenAI',input:950000,output:50000,read:null,write:null,reason:null}]);
  store.commit(secondary,{format:2},true);
  // Seed one old overcount in the isolated home. The host worker must repair
  // it from the event ledger even without an accessible source log.
  store.db.prepare('UPDATE usage_hourly SET input=input+500 WHERE sid=?').run(secondary);
  const cli='12345678-1234-4321-1234-123456789abc',folder=join(root,'codex-home','sessions','2026','12','15');
  mkdirSync(folder,{recursive:true});
  const timestamp=new Date(Date.now()-60000).toISOString();
  const { zstdCompressSync } = await import('node:zlib');
  const forkLog = [
    {type:'session_meta',payload:{id:cli,session_id:'parent',forked_from_id:'parent',timestamp}},
    {type:'session_meta',payload:{id:'parent',timestamp:new Date(Date.now()-120000).toISOString()}},
    {type:'token_usage_record',payload:{thread_id:'parent',response_id:'inherited',model:'gpt-cli',usage:{input_tokens:999,output_tokens:1}}},
    {type:'token_usage_record',payload:{thread_id:cli,session_id:'parent',response_id:'cli',model:'gpt-cli',usage:{input_tokens:200000,output_tokens:50000}}},
  ].map(v=>JSON.stringify({timestamp,...v})).join('\n')+'\n';
  writeFileSync(join(folder, 'rollout-' + cli + '.jsonl.zst'), zstdCompressSync(forkLog));
  const mismatch='12345678-1234-4321-1234-123456789abd';
  writeFileSync(join(folder,'rollout-'+mismatch+'.jsonl'),
    JSON.stringify({timestamp,type:'session_meta',payload:{id:'different-session'}})+'\n');
  const reset=Date.now()+2*86400000;
  for(let i=5;i>=0;i--)store.saveQuotas([{key:'test:five_hour',provider:'codex',account:'示例账号',plan:'示例套餐',label:'5 小时',status:'available',stable:true,remaining:82,unit:'%',at:Date.now()-i*86400000,reset:Date.now()+3600000},{key:'test:extra',provider:'示例来源',account:'示例账号',plan:'',label:'额度',status:'available',stable:false,remaining:18,unit:'credits',at:Date.now(),reset:null},{key:'test:weekly',provider:'codex',account:'示例账号',plan:'示例套餐',label:'每周',status:'available',stable:true,remaining:64+i*5,unit:'%',at:Date.now()-i*86400000,reset}],'ready');
  store.db.close();
}
// The child daemon owns a new registry. Never let an invoking project's
// commands, shell startup adapters or session identity leak into it.
const standalone = withoutSessionTools({ ...process.env, WORKBENCH_SESSION_TOOLS_PATH_ID: '' });
for (const name of ['WORKBENCH_SESSION_TOOLS_PATH_ID', 'WORKBENCH_AGENT_TOKEN', 'WORKBENCH_PROJECT_CONFIG',
  'WORKBENCH_AGENT_ID', 'WORKBENCH_SKILL_GATEWAY', 'PASEO_AGENT_ID', 'PASEO_WORKSPACE_ID', 'PASEO_AGENT_CWD']) {
  delete standalone[name];
}
const env = {
  ...standalone,
  NODE_OPTIONS: `${process.env.NODE_OPTIONS || ""} --expose-gc`.trim(),
  PASEO_HOME: home,
  CODEX_HOME: join(root, "codex-home"),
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
for(const name of Object.keys(env))if(/^WORKBENCH_(AGENT|REVIEW|WORKER|EXECUTION|PROJECT_CONFIG|ROLE)/.test(name))delete env[name];
delete env.WORKBENCH_EXPERIMENTAL_INTEGRATION;
if (process.env.WORKBENCH_LIVE_CACHE === '1') {
  env.GOCACHE = join(root, 'global-go-build');
  env.GOMODCACHE = join(root, 'global-go-mod');
  env.GOTOOLCHAIN = 'local';
  mkdirSync(env.GOCACHE, { recursive: true });
  mkdirSync(env.GOMODCACHE, { recursive: true });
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
      // Cold repository reads share the startup observer queue. Keep this
      // correctness deadline separate from the explicit latency checks below.
      const t = setTimeout(() => reject(new Error(`plugin RPC timeout: ${method}`)), 15000);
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
async function verifyUsage() {
  const query = (model, scope) => client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.usage',{
    action:'query', projectConfig:configs[0], zone:'Asia/Shanghai', scope, filters:{model}, interval:'hour',
    from:Math.floor(Date.now()/3600000)*3600000-7200000, to:Date.now(),
  });
  await wait(async () => {
    const cli = await query('gpt-cli','host');
    const other = await query('gpt-other','host');
    return cli.total.input === 200000 && cli.total.output === 50000 &&
      cli.issues?.some((issue)=>issue.provider === 'codex' && issue.code === 'identity' && issue.count === 1) &&
      other.total.input === 950000 && other.trend.reduce((sum,row)=>sum+row.input,0) === 950000;
  }, 15000);
  const project = await query('gpt-cli','project');
  assert.equal(project.total.input,0);
  assert.ok(!project.issues?.some((issue)=>issue.code === 'identity'));
  assert.equal((await query('gpt-other','project')).total.input,0);
}

try {
  await wait(async () => {
    try {
      await client.connect();
      return true;
    } catch {
      return false;
    }
  });
  if(verifyHostReads||process.env.WORKBENCH_LIVE_SKILLS_ONLY==='1'||process.env.WORKBENCH_LIVE_LANHU==='1'){
    for(const config of configs)await wait(async()=>{const value=await rpc(config,'observer.health');return value.ok&&value.result.implementation==='node';});
    await wait(async()=>{const value=await client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.mcp.status',{});return value.state==='ready';});
    if (verifyHostReads) {
      const { verifyOfflineReads } = await import("./verify-offline-reads.mjs");
      await verifyOfflineReads({client, rpc, config: configs[0], git, port});
      report.checks.push("Git and session RPCs stayed available across an offline signal and reconnect");
    } else if(process.env.WORKBENCH_LIVE_LANHU==='1'){
      const skill=async(action,revision,projectConfig=configs[0])=> (await client.invokePluginRpc('workspace-workbench-paseo',
        'workspace.workbench.local-skills',{projectConfig,action,...(action==='project.list'?{}:{packageId:'lanhu-mcp',revision})})).find(pkg=>pkg.id==='lanhu-mcp');
      const create=async name=>{
        const created=await client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.workspace-create',{
          projectConfig:configs[0],requestId:name,name,repositories:['one'],baseRefs:{}});
        assert.ok(created.ok);
        return wait(async()=> (await rpc(configs[0],'workspace.skill-targets')).result.items.find(item=>item.workspaceId===created.workspaceId));
      };
      const before=await create('lanhu-first');
      const {SkillInstallations}=await import('../server/workspace-skills/installations.ts');
      const store=new SkillInstallations(JSON.parse(readFileSync(configs[0],'utf8')).stateRoot);
      const {roots, ...legacyTarget}=before;
      const legacy=store.install({...legacyTarget,cwd:roots[0]},'lanhu-mcp');
      const initial=await skill('project.list');
      assert.equal(initial.installed,false);
      assert.equal(initial.legacyCopies,1);
      assert.equal(store.integrity(legacy),'intact');
      assert.ok(!existsSync(join(initial.area,'.agents/skills/lanhu-mcp')));
      await assert.rejects(client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.local-skills',
        {projectConfig:configs[0],action:'install',packageId:'lanhu-mcp',cwd:roots[0],...legacyTarget}));
      assert.equal((await skill('project.list')).installed,false);
      const installed=await skill('project.install',initial.revision);
      assert.ok(installed.installed);
      assert.equal(installed.legacyCopies,0);
      assert.equal(store.read(roots[0],'lanhu-mcp'),null);
      assert.equal(installed.area,resolve(configs[0],'..'));
      assert.equal((await skill('project.list',undefined,configs[1])).installed,false);
      const script=join(installed.area,'.agents/skills/lanhu-mcp/scripts/call.mjs');
      const after=await create('lanhu-second');
      for(const cwd of [...before.roots,...after.roots]){
        assert.ok(!existsSync(join(cwd,'.agents/skills/lanhu-mcp')));
        const check=await execFileAsync(process.execPath,[script,'{"action":"check"}'],{cwd,env:{},timeout:15000});
        const {tools}=JSON.parse(check.stdout);
        assert.ok(tools.includes('lanhu_resolve_invite_link') && tools.includes('lanhu_get_pages'));
        assert.equal(tools.length,7);
      }
      await skill('project.disable',installed.revision);
      assert.ok(!existsSync(script));
      report.checks.push('One shared Lanhu installation serves existing and new Workspaces and repositories without host credentials');
    }else{
      report.checks.push('actual plugin and project workers ready for focused document capability UI');
      console.log(JSON.stringify({kind:'ui-ready',url:`http://127.0.0.1:${port}`,project:resolve(configs[0],'..'),continueFile:join(root,'continue')}));
      await wait(()=>existsSync(join(root,'continue')),600000);
    }
    await execFileAsync(cli,['plugin','disable','workspace-workbench-paseo','--host',`127.0.0.1:${port}`,'--json'],{env,timeout:60000});
    await wait(()=>configs.every(config=>!existsSync(join(resolve(config,'..'),'s.sock'))));
    report.checks.push('focused host unload reclaimed project sockets');
  }else{
  if (process.env.WORKBENCH_LIVE_MCP_IDENTITY === '1') await verifyMcpIdentity({client,root,configs,wait,report,
    reload: () => execFileAsync(cli, ['plugin','reload','workspace-workbench-paseo','--host',`127.0.0.1:${port}`,'--json'], {env,timeout:120000}),
  });
  const health = [];
  if(!process.env.WORKBENCH_LIVE_PLUGIN_ROOT){
    // A repository shared across two project areas requires a broad sourceRoot.
    // It must not absorb unrelated host directories that sit underneath it.
    const area = join(root, "scoped"), unrelated = join(root, "unregistered");
    const scopedConfig = join(area, ".workspace-workbench", "project.json");
    mkdirSync(resolve(scopedConfig, ".."), { recursive: true });
    mkdirSync(unrelated);
    writeFileSync(scopedConfig, JSON.stringify({ schemaVersion: 1, project: { id: "scoped" }, sourceRoot: root,
      workspaceRoot: ".", stateRoot: "state", repositories: [{ id: "linked", path: "a/one" }] }));
    const scopedProjects = directory => client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.projects", { directory });
    try {
      writeFileSync(registry, JSON.stringify({ configs: [...configs, scopedConfig] }));
      assert.deepEqual(await scopedProjects(unrelated), []);
      assert.deepEqual((await scopedProjects(area)).map(p => p.configPath), [scopedConfig]);
      assert.deepEqual((await scopedProjects(join(root,"a","one"))).map(p => p.configPath), [configs[0]]);
      report.checks.push("project RPC excluded an unrelated sibling and retained the registered owner of a linked repository");
    } finally {
      writeFileSync(registry, JSON.stringify({ configs }));
    }
    const usage=await client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.usage',{action:'query',projectConfig:configs[0],zone:'Asia/Shanghai',from:0,to:Date.now()});
    assert.ok(Array.isArray(usage.rows));
    report.checks.push('actual plugin usage worker returned SQLite summary');
    if (process.env.WORKBENCH_LIVE_USAGE === '1') {
      await verifyUsage();
      report.checks.push('actual worker counted only child responses from a compressed fork, repaired a legacy hourly aggregate and isolated projects');
    }
  }
  if(!process.env.WORKBENCH_LIVE_PLUGIN_ROOT)for (const method of ['workspace.workbench.session','workspace.workbench.coordinator-review','workspace.workbench.delegate','workspace.workbench.orchestrate','workspace.workbench.agent-review.start','workspace.workbench.artifact.register']) await assert.rejects(client.invokePluginRpc('workspace-workbench-paseo',method,{projectConfig:configs[0]}),/not found|not registered|does not contribute|unknown|unsupported/i);
  if(!process.env.WORKBENCH_LIVE_PLUGIN_ROOT)report.checks.push('retired task, review and artifact registration RPCs are absent from the actual host');
  if(process.env.WORKBENCH_LIVE_CODEX_RETRY==='1')await verifyHostCodexRetry({client,root,configs,wait,report,reload:()=>execFileAsync(cli,['plugin','reload','workspace-workbench-paseo','--host',`127.0.0.1:${port}`,'--json'],{env,timeout:120000})});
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
  // Backend health can finish before the lazy native API connection starts.
  // Exercise that API before asserting its connected status.
  await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.test.host-fault", { action: "probe" });
  const pluginStatus = await wait(async () => {
    const status = await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.backend.status", { projectConfig: configs[0] });
    return status.hostTransport.state === 'connected' ? status : null;
  });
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
  const pluginHeap = async () => (await client.invokePluginRpc(
    "workspace-workbench-paseo", "workspace.workbench.test.host-fault", { action: "gc" }
  )).heapUsed;
  const initialPluginHeap = await pluginHeap();
  const profile = process.env.WORKBENCH_LIVE_RECONNECT_PROFILE === "1";
  const reconnects = profile ? 200 : 100;
  const samples = [];
  if (profile) {
    // Separate delayed initialization from growth caused by reconnects.
    const baselineAt = Date.now();
    for (const delay of [0, 500, 1500]) {
      await new Promise(resolve => setTimeout(resolve, delay));
      samples.push({ reconnects: 0, idleMs: Date.now() - baselineAt, heapDelta: (await pluginHeap()) - initialPluginHeap });
    }
  }
  for (let i = 1; i <= reconnects; i++) {
    const dropped = await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.test.host-fault", { action: "drop" });
    assert.equal(dropped.ok, true);
    const recovered = await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.test.host-fault", { action: "probe" });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.state, "connected");
    if (profile && (i === 1 || i % 20 === 0)) {
      samples.push({ reconnects: i, heapDelta: (await pluginHeap()) - initialPluginHeap });
    }
  }
  if (profile) report.reconnectProfile = samples;
  const recoveredHost = await client.invokePluginRpc("workspace-workbench-paseo", "workspace.workbench.backend.status", { projectConfig: configs[0] });
  // Newer SDKs can reconnect before HostConnection.api() observes the loss.
  // Its diagnostic counter only counts explicit connect() attempts. Prove all
  // recoveries using the actual daemon's accepted hello connections.
  assert.equal(recoveredHost.hostTransport.state, "connected");
  assert.equal(recoveredHost.hostTransport.active, 0);
  const recoveredPluginHeap = await pluginHeap();
  const retainedPluginHeapIncrease = recoveredPluginHeap - initialPluginHeap;
  assert.ok(retainedPluginHeapIncrease <= 20 * 1024 * 1024, `plugin heap grew by ${retainedPluginHeapIncrease} bytes after ${reconnects} reconnects`);
  const hostConnections = await wait(async()=>{const connections=pluginConnections();return connections.length>=connectionCountBaseline+reconnects?connections:null;});
  assert.ok(hostConnections.length > 0 && hostConnections.at(-1).resumed === true, "injected reconnects must reuse the host session");
  assert.ok(hostConnections.at(-1).totalSessions <= connectionBaseline.totalSessions, "injected reconnects accumulated host sessions");
  assert.equal(hostConnections.at(-1).sessionId,connectionBaseline.sessionId,"plugin reconnect changed session identity");
  assert.equal((await rpc(configs[0], "observer.health")).result.process.pid, health[0].result.process.pid);
  report.hostConnection = { ...recoveredHost.hostTransport, hostSessions: hostConnections.at(-1).totalSessions, warmupReconnects: 5, measuredReconnects: reconnects, retainedPluginHeapIncrease };
  report.checks.push(`plugin-owned host API connection recovered from ${reconnects} injected transport closes without plugin or backend reload`);
  report.checks.push(`after connection warmup, ${reconnects} plugin-child reconnects retained less than 20 MiB after GC`);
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
  report.checks.push("new repositories present in subsequent native runtime");
  const publicQueries = [
    ["workspace.list", {}],
    ["workspace.detail", { workspaceId: "sample" }],
    ["workspace.identify", { directory: created.result.treePath }],
    ["workspace.runtime", { workspaceId: "sample" }],
    ["repository.graph", { workspaceId: "sample", repositoryId: "one", historyMode: "full" }],
    ["repository.changes", { workspaceId: "sample", repositoryId: "one", scope: "working" }],
  ];
  for (const [method, params] of publicQueries) {
    const result = await rpc(configs[0], method, params);
    assert.equal(result.ok, true, JSON.stringify(result));
    if (method === "workspace.identify") assert.equal(result.result.matched, true, method);
    else assert.equal(result.result.schemaVersion, "workspace.workbench/v1", method);
  }
  report.checks.push("six public panel RPCs returned Node protocol payloads on the same real repositories");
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
  if (process.env.WORKBENCH_LIVE_USAGE === '1' && !process.env.WORKBENCH_LIVE_PLUGIN_ROOT) {
    await verifyUsage();
    report.checks.push('usage totals and project isolation survived actual plugin reload');
  }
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
      ...(process.env.WORKBENCH_LIVE_TOPICS === '1' ? { topicsFixtureRoot: join(root, 'codex-protocol') } : {}) }));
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
  }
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
