import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext, PluginBeforeRequests } from "@getpaseo/plugin/server";
import { registerAgentIntegration } from "../server/agent-integration.ts";
import { withProject } from "../server/projects.ts";
import { readState } from "../server/session-state.ts";
import { SkillInstallations } from '../server/workspace-skills/installations.ts';

import { McpGatewayManager, setMcpGateway } from "../server/mcp-gateway.ts";

test("Agent creation is not blocked when Paseo becomes temporarily unavailable", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workbench-injection-deferred-")));
  const config = join(root, "project.json");
  writeFileSync(config, JSON.stringify({ sourceRoot: root, workspaceRoot: root, stateRoot: root, agent: { provider: "paseo", bridge: { script: "mcp.mjs", endpoint: "127.0.0.1:6767", autoInject: true } } }));
  const previousHome = process.env.PASEO_HOME;
  const home = mkdtempSync(join(tmpdir(), "workbench-injection-home-"));
  process.env.PASEO_HOME = home;
  const manager = new McpGatewayManager(join(import.meta.dirname, "..", "mcp-gateway.mjs"), undefined,
    async () => ({ ok: false, stage: "endpoint", code: "workbench_paseo_endpoint_unavailable" }));
  setMcpGateway(manager);
  const previous = process.env.WORKSPACE_WORKBENCH_CONFIG;
  process.env.WORKSPACE_WORKBENCH_CONFIG = config;
  const hooks = new Map<string, (input: unknown) => unknown>();
  const server = { before: (name: string, handler: (input: unknown) => unknown) => { hooks.set(name, handler); return () => {}; }, on: () => () => {}, handle: () => {} } as unknown as PluginServerContext;
  const cleanup = registerAgentIntegration(server);
  try {
    const request: PluginBeforeRequests["agent.create"] = { config: { provider: "codex", cwd: root, modeId: "auto", toolPolicy: { preapproved: [] } } };
    const started = Date.now();
    const injected = await hooks.get("agent.create")!({ request }) as typeof request;
    assert.ok(Date.now() - started < 2_000, "Agent creation must not wait for Paseo readiness");
    assert.equal(injected.config.mcpServers?.["workspace-workbench"]?.type, "http");
  } finally {
    cleanup();
    await manager.close();
    setMcpGateway(null);
    if (previousHome === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previousHome;
    if (previous === undefined) delete process.env.WORKSPACE_WORKBENCH_CONFIG; else process.env.WORKSPACE_WORKBENCH_CONFIG = previous;
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test("registered projects need no bridge setup; old sessions acquire their own runtime MCP identity", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workbench-default-injection-")));
  const config = join(root, "project.json");
  const home = join(root, "paseo");
  const previous = { home: process.env.PASEO_HOME, config: process.env.WORKSPACE_WORKBENCH_CONFIG };
  process.env.PASEO_HOME = home;
  process.env.WORKSPACE_WORKBENCH_CONFIG = config;
  const project = { sourceRoot: root, workspaceRoot: root, stateRoot: root };
  writeFileSync(config, JSON.stringify(project));
  const manager = new McpGatewayManager(join(import.meta.dirname, "..", "mcp-gateway.mjs"), undefined,
    async () => ({ ok: true, stage: "ready" }));
  setMcpGateway(manager);
  const hooks = new Map<string, (input: any) => Promise<any>>();
  const server = { before: (name: string, handler: (input: any) => Promise<any>) => { hooks.set(name, handler); return () => {}; }, on: () => () => {}, handle: () => {} } as unknown as PluginServerContext;
  const cleanup = registerAgentIntegration(server);
  try {
    const created = await hooks.get("agent.create")!({ request: { config: { provider: "codex", cwd: root, modeId: "plan" } } });
    assert.ok(created.env.WORKBENCH_AGENT_TOKEN, "new projects inject without an agent section");
    assert.equal(created.config.modeId, "plan");
    const unrelated = { type: "http", url: "http://127.0.0.1:1/mcp" };
    const legacy = { type: 'http', url: 'http://127.0.0.1:2/mcp', headers: { 'X-Workbench-Gateway-Key':'legacy', 'X-Workbench-Project':config } };
    const open = { agentId: "old-session", cwd: root, purpose: "interactive", reason: "resume", env: { CUSTOM: "keep" }, mcpServers: { unrelated, "workspace-workbench": legacy, 'workspace-workbench-session':legacy } };
    const restored = await hooks.get("agent.session_open")!({ request: open });
    const token = restored.env.WORKBENCH_AGENT_TOKEN;
    assert.ok(token);
    assert.notEqual(token, created.env.WORKBENCH_AGENT_TOKEN);
    assert.equal(restored.env.WORKBENCH_AGENT_ID, open.agentId);
    assert.equal(restored.env.CUSTOM, "keep");
    assert.deepEqual(restored.mcpServers.unrelated, unrelated);
    assert.deepEqual(Object.keys(restored.mcpServers).sort(), ['unrelated','workspace-workbench']);
    assert.equal(restored.mcpServers["workspace-workbench"].headers.Authorization, `Bearer ${token}`);
    assert.deepEqual(withProject({ projectConfig: config }, () => readState(`context:${token}`)), { agentId: open.agentId, cwd: root });
    assert.deepEqual(withProject({ projectConfig: config }, () => readState(`session:${open.agentId}`)), { token });
    const resumed = await hooks.get("agent.session_open")!({ request: open });
    assert.equal(resumed.env.WORKBENCH_AGENT_TOKEN, token, "same Agent can recover its exact identity again");
    const existing = await hooks.get('agent.session_open')!({request: {...open, env: restored.env, mcpServers: {unrelated}}});
    assert.deepEqual(Object.keys(existing.mcpServers), ['unrelated'], 'a saved-token session does not receive a second runtime entry');
    const legacySkills=new SkillInstallations(root),legacyRow=legacySkills.install({cwd:root,workspaceId:'legacy',workspaceName:'Legacy',instanceKey:'legacy'},'dingtalk-resources');
    const legacySession=await hooks.get('agent.session_open')!({request:{...open,agentId:'legacy-skill-session'}});
    assert.ok(legacySession.env.WORKBENCH_SKILL_GATEWAY);assert.equal(legacySession.appendSystemPrompt,undefined,'an explicitly installed legacy Skill keeps its native catalog location');
    legacySkills.remove(root,legacyRow.packageId,legacyRow.revision);
    mkdirSync(join(root,'workspace-skills'),{recursive:true});
    const brokenPolicy=join(root,'workspace-skills/project-dingtalk.json');writeFileSync(brokenPolicy,'{');
    const withoutSkill=await hooks.get('agent.session_open')!({request:{...open,agentId:'skill-unavailable-session'}});
    assert.ok(withoutSkill.env.WORKBENCH_AGENT_TOKEN,'an unavailable Skill must preserve the native session identity');
    assert.ok(withoutSkill.mcpServers['workspace-workbench']);assert.equal(withoutSkill.env.WORKBENCH_SKILL_GATEWAY,undefined);
    rmSync(brokenPolicy);
    const collision = {...open, agentId:'unrelated-collision', mcpServers: {'workspace-workbench':unrelated}};
    assert.deepEqual(await hooks.get('agent.session_open')!({request:collision}),collision);
    const other = await hooks.get("agent.session_open")!({ request: { ...open, agentId: "parallel-session" } });
    assert.notEqual(other.env.WORKBENCH_AGENT_TOKEN, token, "a shared cwd never shares authorship");
    const forged = { ...open, agentId: "parallel-session", env: { WORKBENCH_AGENT_TOKEN: token } };
    assert.deepEqual(await hooks.get("agent.session_open")!({ request: forged }), forged);
    for (const request of [
      { ...open, purpose: "history" },
      { ...open, env: { WORKBENCH_WORKER_WORKSPACE: "worker" } },
      { ...open, env: { WORKBENCH_REVIEW_ONLY: "1" } },
      { ...open, mcpServers: undefined, agentId: "old-host-session" },
    ]) assert.deepEqual(await hooks.get("agent.session_open")!({ request }), request);
    writeFileSync(config, JSON.stringify({ ...project, agent: { bridge: { autoInject: false } } }));
    assert.deepEqual(await hooks.get("agent.session_open")!({ request: open }), open);
    const disabledCreate = { config: { provider: "codex", cwd: root }, env: {} };
    assert.deepEqual(await hooks.get("agent.create")!({ request: disabledCreate }), disabledCreate);
  } finally {
    cleanup(); await manager.close(); setMcpGateway(null);
    if (previous.home === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous.home;
    if (previous.config === undefined) delete process.env.WORKSPACE_WORKBENCH_CONFIG; else process.env.WORKSPACE_WORKBENCH_CONFIG = previous.config;
    rmSync(root, { recursive: true, force: true });
  }
});
