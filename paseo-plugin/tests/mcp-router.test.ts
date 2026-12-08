import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
// @ts-expect-error The MCP policy is intentionally a JavaScript runtime module.
import { requestBudget } from "../shared/mcp-policy.mjs";

process.env.WORKBENCH_PASEO_ENDPOINT = "ws://127.0.0.1:1/ws";
process.env.WORKBENCH_PROJECT_CONFIG = "/tmp/workbench-mcp-router-test.json";
process.env.WORKBENCH_AGENT_TOKEN = "workbench-mcp-router-test";
// @ts-expect-error The router is an intentionally untyped MCP JavaScript entrypoint.
const { handle } = await import("../shared/mcp-router.mjs");

test("workspace create recovers when the Paseo endpoint appears after MCP startup", async () => {
  const home = mkdtempSync(join(tmpdir(), "workbench-endpoint-recovery-"));
  const previousHome = process.env.PASEO_HOME;
  const previousEndpoint = process.env.WORKBENCH_PASEO_ENDPOINT;
  const originalConnect = DaemonClient.prototype.connect;
  const originalClose = DaemonClient.prototype.close;
  const originalInvoke = DaemonClient.prototype.invokePluginRpc;
  process.env.PASEO_HOME = home;
  delete process.env.WORKBENCH_PASEO_ENDPOINT;
  DaemonClient.prototype.connect = async function () {};
  DaemonClient.prototype.close = async function () {};
  DaemonClient.prototype.invokePluginRpc = async function () { return { ok: true, operationId: "recovered" }; };
  try {
    const request = { method: "tools/call", params: { name: "workbench_workspace_create", arguments: { name: "recovered" } } };
    const unavailable = await handle(request);
    assert.equal(unavailable.isError, true);
    assert.match(String(unavailable.content[0]?.text), /workbench_paseo_endpoint_unavailable/);
    writeFileSync(join(home, "paseo.pid"), JSON.stringify({ listen: "127.0.0.1:6767" }));
    const response = await handle(request);
    assert.equal(response.isError, false);
    assert.match(String(response.content[0]?.text), /recovered/);
  } finally {
    if (previousHome === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previousHome;
    if (previousEndpoint === undefined) delete process.env.WORKBENCH_PASEO_ENDPOINT; else process.env.WORKBENCH_PASEO_ENDPOINT = previousEndpoint;
    DaemonClient.prototype.connect = originalConnect;
    DaemonClient.prototype.close = originalClose;
    DaemonClient.prototype.invokePluginRpc = originalInvoke;
    rmSync(home, { recursive: true, force: true });
  }
});

test("HTTP context does not inherit a different process project when its header is missing", async () => {
  const response = await handle({ method: "tools/call", params: {
    name: "workbench_workspace_create", arguments: { name: "missing-project" },
  } }, {}, { projectConfig: "", token: "", endpoint: "ws://127.0.0.1:1/ws" });
  assert.equal(response.isError, true);
  assert.match(String(response.content[0]?.text), /workbench_project_config_unavailable/);
});

test("missing session identity fails before dispatch and cannot be repaired by connection retries", async () => {
  const original = DaemonClient.prototype.invokePluginRpc;
  let dispatched = 0;
  DaemonClient.prototype.invokePluginRpc = async function () { dispatched++; return { ok: true }; };
  try {
    const response = await handle({ method: "tools/call", params: { name: "workbench_change_notes_write", arguments: { workspaceId: "sample" } } }, {}, { token: "" });
    const result = JSON.parse(response.content[0].text);
    assert.equal(result.error.code, "workbench_agent_token_unavailable");
    assert.equal(result.error.retryable, false);
    assert.equal(result.error.dispatched, false);
    assert.equal(result.error.stage, "context");
    assert.equal(result.error.nextAction, "resume_session_to_attach_workbench");
    assert.equal(dispatched, 0);
    assert.doesNotMatch(JSON.stringify(result), /workbench-mcp-router-test/);
  } finally { DaemonClient.prototype.invokePluginRpc = original; }
});

test("connection status distinguishes a healthy service from a missing request identity", async () => {
  const home = mkdtempSync(join(tmpdir(), "workbench-context-probe-"));
  const previousHome = process.env.PASEO_HOME;
  writeFileSync(join(home, "paseo.pid"), JSON.stringify({ listen: "127.0.0.1:6767" }));
  process.env.PASEO_HOME = home;
  const original = { connect: DaemonClient.prototype.connect, close: DaemonClient.prototype.close, invoke: DaemonClient.prototype.invokePluginRpc };
  DaemonClient.prototype.connect = async function () {};
  DaemonClient.prototype.close = async function () {};
  DaemonClient.prototype.invokePluginRpc = async function (_plugin, _method, input: any) { return { ok: true, ...(input?.token==='validated-identity' ? {context:{identityValidated:true,agentId:'verified-agent'}} : {}) }; };
  try {
    for (const token of ["", "private-identity"]) {
      const response = await handle({ method: "tools/call", params: { name: "workbench_connection_status", arguments: {} } }, {}, { token });
      const status = JSON.parse(response.content[0].text);
      assert.equal(status.ok, true);
      assert.equal(status.context.projectConfigured, true);
      assert.equal(status.context.agentTokenPresent, Boolean(token));
      assert.equal(status.context.identityValidated, false, "presence must not claim identity validation");
      assert.equal(status.context.nextAction, token ? undefined : "resume_session_to_attach_workbench");
      assert.doesNotMatch(JSON.stringify(status), /private-identity/);
    }
    const response = await handle({ method:'tools/call',params:{name:'workbench_connection_status',arguments:{}} }, {}, {token:'validated-identity'});
    const status=JSON.parse(response.content[0].text);
    assert.equal(status.context.identityValidated,true);assert.equal(status.context.agentId,'verified-agent');
    assert.doesNotMatch(JSON.stringify(status),/validated-identity/);
  } finally {
    DaemonClient.prototype.connect = original.connect; DaemonClient.prototype.close = original.close; DaemonClient.prototype.invokePluginRpc = original.invoke;
    if (previousHome === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  }
});

test("workspace create uses the direct Git operation RPC instead of Agent orchestration", async () => {
  const originalConnect = DaemonClient.prototype.connect;
  const originalClose = DaemonClient.prototype.close;
  const originalInvoke = DaemonClient.prototype.invokePluginRpc;
  const seen: unknown[] = [];
  DaemonClient.prototype.connect = async function () {};
  DaemonClient.prototype.close = async function () {};
  DaemonClient.prototype.invokePluginRpc = async function (...args: unknown[]) {
    seen.push(args);
    return { ok: true, operationId: "create-direct-1", workspaceId: "direct" };
  };
  try {
    const response = await handle({ method: "tools/call", params: {
      name: "workbench_workspace_create",
      arguments: { requestId: "create-direct-1", name: "direct", repositories: ["one"] },
    } });
    assert.equal(response.isError, false);
    assert.equal((seen.at(-1) as unknown[])[1], "workspace.workbench.workspace-create");
    assert.equal(((seen.at(-1) as unknown[])[2] as { requestId: string }).requestId, "create-direct-1");
  } finally {
    DaemonClient.prototype.connect = originalConnect;
    DaemonClient.prototype.close = originalClose;
    DaemonClient.prototype.invokePluginRpc = originalInvoke;
  }
});

test("write budgets and default create IDs remain stable across an uncertain response", async () => {
  assert.equal(requestBudget({ method: "tools/call", params: { name: "workbench_workspace_create" } }), 55_000);
  assert.equal(requestBudget({ method: "tools/call", params: { name: "workbench_workspace_add_repositories" } }), 55_000);
  assert.equal(requestBudget({ method: "tools/call", params: { name: "workbench_workspace_operation_status" } }), 55_000);
  assert.equal(requestBudget({ method: "tools/call", params: { name: "workbench_connection_status" } }), 6_000);
  const originalConnect = DaemonClient.prototype.connect;
  const originalClose = DaemonClient.prototype.close;
  const originalInvoke = DaemonClient.prototype.invokePluginRpc;
  const seen: Array<{ requestId: string }> = [];
  DaemonClient.prototype.connect = async function () {};
  DaemonClient.prototype.close = async function () {};
  DaemonClient.prototype.invokePluginRpc = async function (_plugin: string, _method: string, args: unknown) {
    seen.push(args as { requestId: string });
    throw new Error("Transport not connected");
  };
  try {
    const request = { method: "tools/call", params: { name: "workbench_workspace_create",
      arguments: { name: "stable", repositories: ["one"], baseRefs: { one: "main" } } } };
    const first = await handle(request);
    const second = await handle(request);
    assert.equal(first.isError, true);
    assert.equal(seen[0].requestId, seen[1].requestId);
    assert.match(seen[0].requestId, /^workbench-create-/);
    const error = JSON.parse(first.content[0].text).error;
    assert.equal(error.dispatched, true);
    assert.equal(error.requestId, seen[0].requestId);
    assert.equal(error.statusTool, "workbench_workspace_operation_status");
  } finally {
    DaemonClient.prototype.connect = originalConnect;
    DaemonClient.prototype.close = originalClose;
    DaemonClient.prototype.invokePluginRpc = originalInvoke;
  }
});

test("workspace add repositories uses the direct Git operation RPC", async () => {
  const originalConnect = DaemonClient.prototype.connect;
  const originalClose = DaemonClient.prototype.close;
  const originalInvoke = DaemonClient.prototype.invokePluginRpc;
  const seen: unknown[] = [];
  DaemonClient.prototype.connect = async function () {};
  DaemonClient.prototype.close = async function () {};
  DaemonClient.prototype.invokePluginRpc = async function (...args: unknown[]) {
    seen.push(args);
    return { ok: true, workspaceId: "existing", addedRepositories: ["schema"] };
  };
  const previousToken = process.env.WORKBENCH_AGENT_TOKEN;
  delete process.env.WORKBENCH_AGENT_TOKEN;
  try {
    const response = await handle({ method: "tools/call", params: {
      name: "workbench_workspace_add_repositories",
      arguments: { workspaceId: "existing", repositories: ["schema"] },
    } });
    assert.equal(response.isError, false);
    assert.equal((seen.at(-1) as unknown[])[1], "workspace.workbench.workspace-add-repositories");
  } finally {
    if (previousToken === undefined) delete process.env.WORKBENCH_AGENT_TOKEN;
    else process.env.WORKBENCH_AGENT_TOKEN = previousToken;
    DaemonClient.prototype.connect = originalConnect;
    DaemonClient.prototype.close = originalClose;
    DaemonClient.prototype.invokePluginRpc = originalInvoke;
  }
});

test('connection status inherits cancellation instead of starting a fresh readiness timeout', async () => {
  const home = mkdtempSync(join(tmpdir(), 'workbench-status-cancel-'));
  const previous = process.env.PASEO_HOME;
  const original = DaemonClient.prototype.connect;
  process.env.PASEO_HOME = home;
  writeFileSync(join(home, 'paseo.pid'), JSON.stringify({listen:'0.0.0.0:6767'}));
  let connects = 0;
  DaemonClient.prototype.connect = async function () { connects++; };
  const controller = new AbortController(); controller.abort();
  try {
    const response = await handle({method:'tools/call',params:{name:'workbench_connection_status',arguments:{}}}, {signal:controller.signal,deadline:Date.now()+6000});
    assert.equal(response.isError,true); assert.equal(connects,0);
  } finally {
    DaemonClient.prototype.connect = original;
    if(previous===undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous;
    rmSync(home,{recursive:true,force:true});
  }
});

test('generic skill HTTP call is absent from MCP catalog and dispatches only with interactive identity',async()=>{
 const original={connect:DaemonClient.prototype.connect,close:DaemonClient.prototype.close,invoke:DaemonClient.prototype.invokePluginRpc};
 const seen:any[]=[];DaemonClient.prototype.connect=async function(){};DaemonClient.prototype.close=async function(){};
 DaemonClient.prototype.invokePluginRpc=async function(...args:any[]){seen.push(args);return {ok:true,result:{state:'permission_required',readable:false}};};
 try{
  const list=await handle({method:'tools/list'});assert.ok(!list.tools.some((tool:any)=>/skill|dingtalk/.test(tool.name)));
  const request={method:'workbench/skills/call',params:{packageId:'dingtalk-resources',cwd:'/fixture/a',action:'read',input:{url:'https://alidocs.dingtalk.com/i/nodes/fixture',operation:'documents.fetch'}}};
  const response=await handle(request);assert.equal(response.isError,false);assert.equal(seen[0][1],'workspace.workbench.skill-call');assert.equal(seen[0][2].cwd,'/fixture/a');
  for(const context of [{role:'worker'},{role:'reviewer'},{role:'unknown'},{token:''}]){const denied=await handle(request,{},context);assert.equal(denied.isError,true);}
  assert.equal(seen.length,1);
 }finally{DaemonClient.prototype.connect=original.connect;DaemonClient.prototype.close=original.close;DaemonClient.prototype.invokePluginRpc=original.invoke;}
});
