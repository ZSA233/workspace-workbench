import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

// A test launched from an execution/reviewer session must not inherit that
// session's MCP role. Each case explicitly selects its own role below.
const mcpEnv = { ...process.env };
delete mcpEnv.WORKBENCH_REVIEW_ONLY;
delete mcpEnv.WORKBENCH_EXECUTION_REPORT_ONLY;

test("MCP exposes only the public Workbench tool names with compact schemas", () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("../mcp.mjs", import.meta.url))], {
    encoding: "utf8",
    env: mcpEnv,
    input: '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}\n',
  });
  assert.equal(result.status, 0, result.stderr);
  const response = JSON.parse(result.stdout.trim()) as { result: { tools: Array<{ name: string; description: string; inputSchema: { required: string[]; properties: Record<string, { description?: string }> } }> } };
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

test("review and execution MCP processes expose only their role tools", () => {
  const input = '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}\n';
  const reviewer = spawnSync(process.execPath, [fileURLToPath(new URL("../mcp.mjs", import.meta.url))], { encoding: "utf8", input, env: { ...mcpEnv, WORKBENCH_REVIEW_ONLY: "1" } });
  assert.equal(reviewer.status, 0, reviewer.stderr);
  assert.deepEqual(JSON.parse(reviewer.stdout.trim()).result.tools.map((tool: { name: string }) => tool.name), ["workbench_reviewer_read", "workbench_reviewer_result", "workbench_handoff_read", "workbench_handoff_search", "workbench_handoff_asset", "workbench_connection_status"]);
  const execution = spawnSync(process.execPath, [fileURLToPath(new URL("../mcp.mjs", import.meta.url))], { encoding: "utf8", input, env: { ...mcpEnv, WORKBENCH_EXECUTION_REPORT_ONLY: "1" } });
  assert.equal(execution.status, 0, execution.stderr);
  assert.deepEqual(JSON.parse(execution.stdout.trim()).result.tools.map((tool: { name: string }) => tool.name), ["workbench_execution_report", "workbench_handoff_read", "workbench_handoff_search", "workbench_handoff_asset", "workbench_change_notes_read", "workbench_change_notes_write", "workbench_connection_status"]);
});

test("independent execution MCP keeps public tools and completion reporting", () => {
  const input = '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}\n';
  const worker = spawnSync(process.execPath, [fileURLToPath(new URL("../mcp.mjs", import.meta.url))], {
    encoding: "utf8",
    input,
    env: { ...mcpEnv, WORKBENCH_EXECUTION_REPORT: "1" },
  });
  assert.equal(worker.status, 0, worker.stderr);
  const names = JSON.parse(worker.stdout.trim()).result.tools.map((tool: { name: string }) => tool.name);
  assert.ok(names.includes("workbench_workspace_submit"));
  assert.ok(names.includes("workbench_execution_report"));
  assert.equal(names.includes("workbench_reviewer_result"), false);
});

test("MCP initialization gives coordinator guidance only to interactive sessions", () => {
  for (const role of ["interactive", "WORKBENCH_REVIEW_ONLY", "WORKBENCH_EXECUTION_REPORT_ONLY"]) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("../mcp.mjs", import.meta.url))], {
      encoding: "utf8", timeout: 10_000,
      env: { ...mcpEnv, ...(role === "interactive" ? {} : { [role]: "1" }) },
      input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }) + "\n",
    });
    assert.equal(result.status, 0, result.stderr);
    const response = JSON.parse(result.stdout.trim()).result;
    assert.equal(response.protocolVersion, "2024-11-05");
    if (role === "interactive") assert.match(response.instructions, /end this turn/);
    else assert.equal(response.instructions, undefined);
  }
});
