import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { after, before } from "node:test";

const home = mkdtempSync(join(tmpdir(), 'workbench-http-tools-'));
const key = randomUUID();
let child: ChildProcess;
let url: string;
before(async () => {
  const env = { ...process.env };
  // HTTP headers select each case's role, independently of the invoking Agent.
  for (const name of ['WORKBENCH_ROLE', 'WORKBENCH_REVIEW_ONLY', 'WORKBENCH_EXECUTION_REPORT_ONLY', 'WORKBENCH_EXECUTION_REPORT']) delete env[name];
  child = spawn(process.execPath, [fileURLToPath(new URL('../mcp-gateway.mjs', import.meta.url))], {
    env: { ...env, PASEO_HOME: home, WORKBENCH_GATEWAY_PARENT_PID: String(process.pid),
      WORKBENCH_GATEWAY_PORT: '0', WORKBENCH_GATEWAY_KEY: key, WORKBENCH_DIAGNOSTICS_ROOT: home },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errors = '';
  child.stderr!.on('data', chunk => { errors = (errors + String(chunk)).slice(-8000); });
  const port = await new Promise<number>((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(Error('HTTP MCP start timeout: ' + errors)), 5000);
    child.stdout!.on('data', chunk => {
      buffer += String(chunk);
      for (;;) {
        const end = buffer.indexOf('\n'); if (end < 0) break;
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        const event = JSON.parse(line);
        if (event.event === 'ready') { clearTimeout(timer); resolve(event.port); }
      }
    });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); reject(Error(`HTTP MCP exited: ${code}: ${errors}`)); });
  });
  url = `http://127.0.0.1:${port}/mcp`;
});
after(async () => {
  if (child && child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited; }
  rmSync(home, { recursive: true, force: true });
});
async function mcp(method: string, role = 'interactive', params = {}) {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json',
      'X-Workbench-Gateway-Key': key, 'X-Workbench-Role': role },
      body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method, params }), signal: controller.signal });
    assert.equal(response.status, 200);
    const result = await response.json(); assert.equal(result.error, undefined);
    return result;
  } finally { clearTimeout(timer); }
}

test("HTTP MCP exposes only the public Workbench tool names with compact schemas", async () => {
  const response = await mcp('tools/list') as { result: { tools: Array<{ name: string; description: string; inputSchema: { required: string[]; properties: Record<string, { description?: string }> } }> } };
  assert.ok(JSON.stringify(response.result.tools).length < 36_000, 'review tool-catalog growth instead of silently expanding every session');
  assert.deepEqual(response.result.tools.map((tool) => tool.name), [
    "workbench_change_notes_read", "workbench_change_notes_write",
    "workbench_handoff_read", "workbench_handoff_search", "workbench_handoff_asset",
    "workbench_session_status", "workbench_session_message", "workbench_session_history", "workbench_session_wait", "workbench_session_stop", "workbench_review_read", "workbench_review_result",
    "workbench_artifact_register",
    "workbench_workspace_preview",
    "workbench_workspace_execute",
    "workbench_workspace_status",
    "workbench_workspace_submit",
    "workbench_workspace_create",
    "workbench_workspace_delegate",
    "workbench_workspace_add_repositories",
    "workbench_workspace_operation_status",
    "workbench_connection_status",
    "workbench_review_preview",
    "workbench_review_execute",
    "workbench_review_status",
    "workbench_review_stop",
    "workbench_review_resume",
  ]);
  const preview = response.result.tools.find((tool) => tool.name === "workbench_workspace_preview")!;
  const execute = response.result.tools.find((tool) => tool.name === "workbench_workspace_execute")!;
  const status = response.result.tools.find((tool) => tool.name === "workbench_workspace_status")!;
  const create = response.result.tools.find((tool) => tool.name === "workbench_workspace_create")!;
  const operationStatus = response.result.tools.find((tool) => tool.name === "workbench_workspace_operation_status")!;
  assert.match(preview.description, /without Git changes/);
  assert.match(preview.description, /local/);
  assert.match(execute.description, /requestId alone/);
  assert.match(status.description, /request ID/);
  assert.match(create.inputSchema.properties.repositories.description ?? "", /Exact IDs take priority.*\/project\/h5\/compose/);
  assert.match(create.inputSchema.properties.baseRefs.description ?? "", /\{"\/project\/h5\/compose":"HEAD"\}/);
  assert.match(operationStatus.description, /rejected before journaling has no status/);
  for (const name of ['workbench_workspace_create','workbench_workspace_submit','workbench_workspace_preview','workbench_workspace_execute']) {
    const properties=response.result.tools.find(t=>t.name===name)!.inputSchema.properties;
    assert.deepEqual((properties.purpose as any).enum,['development','test-integration','diagnostic']);
    assert.equal((properties.requirementWorkspaceIds as any).maxItems,32);
  }
  const notes = response.result.tools.find(tool => tool.name === 'workbench_change_notes_write')!;
  const anchor = (notes.inputSchema as any).properties.batch.properties.operations.items.properties.content.properties.anchors.items;
  const line = anchor.anyOf.find((branch: any) => branch.properties.side.enum.includes('new'));
  const file = anchor.anyOf.find((branch: any) => branch.properties.side.enum.includes('file'));
  assert.deepEqual(line.required, ['path', 'side', 'start', 'end']);
  assert.equal('start' in file.properties || 'end' in file.properties, false);
  assert.match(notes.description, /text needs old\/new start\/end/);
  for (const tool of response.result.tools) {
    assert.ok(tool.description.length < 180);
    if (tool.name === "workbench_artifact_register") assert.deepEqual(tool.inputSchema.required, ["artifact"]);
    if (tool.name === "workbench_workspace_preview") assert.deepEqual(tool.inputSchema.required, ["requestId", "handoff"]);
    if (tool.name === "workbench_workspace_execute") assert.deepEqual(tool.inputSchema.required, ["requestId"]);
    if (tool.name === "workbench_workspace_status") assert.deepEqual(tool.inputSchema.required, ["requestId"]);
    if (tool.name === "workbench_workspace_submit") assert.deepEqual(tool.inputSchema.required, ["task"]);
    if (tool.name === "workbench_workspace_create") assert.deepEqual(tool.inputSchema.required, ["name"]);
    if (tool.name === "workbench_workspace_delegate") assert.deepEqual(tool.inputSchema.required, ["workspaceId", "parentAgentId", "handoff"]);
    if (tool.name === "workbench_workspace_add_repositories") assert.deepEqual(tool.inputSchema.required, ["workspaceId", "repositories"]);
    if (tool.name === "workbench_workspace_operation_status") assert.deepEqual(tool.inputSchema.required, ["operationId"]);
    if (["workbench_review_preview", "workbench_review_status", "workbench_review_stop", "workbench_review_resume"].includes(tool.name)) assert.deepEqual(tool.inputSchema.required, ["workspaceId"]);
    if (tool.name === "workbench_review_execute") assert.deepEqual(tool.inputSchema.required, ["workspaceId", "action"]);
  }
});

test("HTTP review and execution connections expose only their role tools", async () => {
  const reviewer = await mcp('tools/list', 'reviewer');
  assert.deepEqual(reviewer.result.tools.map((tool: { name: string }) => tool.name), ["workbench_reviewer_read", "workbench_reviewer_result", "workbench_handoff_read", "workbench_handoff_search", "workbench_handoff_asset", "workbench_connection_status"]);
  const execution = await mcp('tools/list', 'execution-report');
  assert.deepEqual(execution.result.tools.map((tool: { name: string }) => tool.name), ["workbench_execution_report", "workbench_handoff_read", "workbench_handoff_search", "workbench_handoff_asset", "workbench_change_notes_read", "workbench_change_notes_write", "workbench_connection_status"]);
});

test("independent HTTP execution keeps public tools and completion reporting", async () => {
  const worker = await mcp('tools/list', 'worker');
  const names = worker.result.tools.map((tool: { name: string }) => tool.name);
  assert.ok(names.includes("workbench_workspace_submit"));
  assert.ok(names.includes("workbench_execution_report"));
  assert.equal(names.includes("workbench_reviewer_result"), false);
});

test("HTTP initialization gives coordinator guidance only to interactive sessions", async () => {
  for (const role of ["interactive", "reviewer", "execution-report"]) {
    const response = (await mcp('initialize', role, { protocolVersion: "2024-11-05" })).result;
    assert.equal(response.protocolVersion, "2024-11-05");
    assert.equal(response._meta.workbench.transport, 'http');
    if (role === "interactive") assert.match(response.instructions, /end this turn/);
    else assert.equal(response.instructions, undefined);
  }
});
