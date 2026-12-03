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
      WORKBENCH_EXPERIMENTAL_INTEGRATION:'0', WORKBENCH_GATEWAY_PORT: '0', WORKBENCH_GATEWAY_KEY: key, WORKBENCH_DIAGNOSTICS_ROOT: home },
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

test('HTTP MCP exposes only the retained compact Git and explanation tools',async()=>{
 const {result}=await mcp('tools/list');
 assert.deepEqual(result.tools.map((t:any)=>t.name),['workbench_workspace_create','workbench_workspace_add_repositories','workbench_workspace_operation_status','workbench_change_notes_read','workbench_change_notes_write','workbench_connection_status']);
 assert.ok(JSON.stringify(result.tools).length<16000);
 const create=result.tools.find((t:any)=>t.name==='workbench_workspace_create');
 assert.deepEqual(create.inputSchema.properties.purpose.enum,['development','test-integration','diagnostic']);
 assert.equal(create.inputSchema.properties.requirementWorkspaceIds.maxItems,32);
 assert.ok(create.inputSchema.properties.parentWorkspaceId);
 const notes=result.tools.find((t:any)=>t.name==='workbench_change_notes_write');
 assert.equal(notes.annotations.readOnlyHint,false);
});
test('retired and unknown HTTP roles never fall back to interactive privileges',async()=>{
 for(const role of ['reviewer','execution-report','worker','unknown']){
  const {result}=await mcp('tools/list',role);assert.deepEqual(result.tools.map((t:any)=>t.name),['workbench_connection_status']);
  const call=await mcp('tools/call',role,{name:'workbench_workspace_create',arguments:{name:'forbidden'}});assert.equal(call.result.isError,true);assert.match(call.result.content[0].text,/workbench_tool_unavailable/);
 }
});
test('retired MCP tools reject before host dispatch',async()=>{
 for(const name of ['workbench_workspace_submit','workbench_workspace_execute','workbench_workspace_preview','workbench_workspace_delegate','workbench_review_read','workbench_session_message','workbench_handoff_read','workbench_artifact_register','workbench_execution_report']){
  const call=await mcp('tools/call','interactive',{name,arguments:{}});assert.equal(call.result.isError,true);assert.match(call.result.content[0].text,/workbench_tool_unavailable/);
 }
});
