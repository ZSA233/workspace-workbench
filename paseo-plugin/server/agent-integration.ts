import { localSkillInstructions } from './workspace-skills/local.ts';
import { bindCommunicationsSkills } from './workspace-skills/communications.ts';
import type { WorkbenchExtensions } from './extensions.ts';
import { bindWorkspaceSkills } from './workspace-skills/service.ts';
import { ProjectSkills } from './workspace-skills/project.ts';
import { withoutSessionTools } from './project-command-path.ts';
import { bindSessionEnvironment, bindSessionRuntime } from './session-environment.ts';
import { sessionChanged } from "./session-observation.ts";
import { randomUUID } from "node:crypto";
import { readFileSync } from './io/fs.ts';

import type { PluginBeforeRequests, PluginServerContext } from "@getpaseo/plugin/server";
import { registeredProjects, resolveProject, withProject } from "./projects.ts";
import { readState, writeState } from "./session-state.ts";
import { agentContextQuery } from "../shared/session-context.ts";
import { liveAgentIdentity, type AgentIdentity } from "./agent-identity.ts";
import { getMcpGateway, mcpGatewayConfig } from "./mcp-gateway.ts";
import { isWorkbenchMcpServer, migrateLegacyProjectMcp, sessionMcpConfiguration } from './mcp-configuration.ts';

function bridgeEnabled(configPath: string): boolean {
  try {
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    const bridge = config.agent?.bridge;
    // Registration already associates native Paseo sessions with this project.
    // Legacy bridge script/provider settings configure delegation, not whether
    // ordinary sessions may use Workbench tools.
    return bridge?.autoInject !== false;
  } catch {
    // A stale or temporarily unreadable project config must not make the
    // host reject an otherwise valid Agent creation request.
    return false;
  }
}

// Recent Paseo hosts add runtime MCP servers at session-open, including for
// sessions created before this plugin was installed. Detect the additive host
// capability instead of requiring old projects to rewrite their configuration.
type SessionOpen = PluginBeforeRequests["agent.session_open"] & {
  mcpServers?: NonNullable<PluginBeforeRequests["agent.create"]["config"]["mcpServers"]>;
  appendSystemPrompt?: string[];
};

function unbound<T extends { env?: Record<string, string> }>(request: T): T {
  if (!request.env?.WORKBENCH_SESSION_TOOLS) return request;
  return { ...request, env: withoutSessionTools(request.env) };
}

// A previously misrouted session may carry saved runtime contributions. Only
// retire the binding recorded for this exact agent and cwd. Leave user MCPs alone.
function unregisteredSession(request: SessionOpen) {
  const unowned = unbound(request);
  const token = request.env?.WORKBENCH_AGENT_TOKEN;
  const projectConfig = request.env?.WORKBENCH_PROJECT_CONFIG;
  if (!token || !projectConfig) return unowned;
  try {
    const prior = withProject({ projectConfig }, () => readState<AgentIdentity>(`context:${token}`));
    if (!prior || prior.workspaceId || prior.agentId !== request.agentId || prior.cwd !== request.cwd) return unowned;
    const env = { ...unowned.env };
    for (const name of ["WORKBENCH_AGENT_TOKEN", "WORKBENCH_PROJECT_CONFIG", "WORKBENCH_AGENT_ID", "WORKBENCH_SKILL_GATEWAY"]) delete env[name];
    const mcpServers = request.mcpServers && Object.fromEntries(Object.entries(request.mcpServers).filter(([, server]) =>
      !isWorkbenchMcpServer(server) || !("headers" in server) || server.headers?.["X-Workbench-Project"] !== projectConfig));
    return { ...unowned, env, ...(mcpServers ? { mcpServers } : {}) };
  } catch { return unowned; }
}

export function registerAgentIntegration(server: PluginServerContext, extensions?: WorkbenchExtensions): () => void {
  const cleanups = [server.before("agent.create", async ({ request }) => {
    if (request.env?.WORKBENCH_WORKER_WORKSPACE || request.env?.WORKBENCH_REVIEW_ONLY) return unbound(request);
    let project;
    try { project = resolveProject({ directory: request.config.cwd }); } catch { return unbound(request); }
    request = {...request,...await bindSessionRuntime(project,request.config,request.env || {})};
    if (!bridgeEnabled(project.configPath)) return request;
    const token = randomUUID();
    let gateway, mcpConfig;
    try {
      // The HTTP endpoint is stable before Paseo's endpoint/RPC is ready.
      // Do not turn a transient MCP outage into a host-level Agent creation
      // failure; tool calls will report the connection state and recover once
      // the local Paseo daemon is available again.
      gateway = await mcpGatewayConfig(project.configPath, token, "interactive", undefined, { waitForReady: false });
      mcpConfig = sessionMcpConfiguration(request.config, gateway);
      migrateLegacyProjectMcp(project, request.config.cwd);
    } catch (error) {
      // A port/process failure is still isolated to Workbench MCP. Agent
      // creation itself belongs to the host and must remain possible.
      console.warn("workbench_agent_mcp_deferred", error instanceof Error ? error.message : String(error));
      return request;
    }
    const environment = { WORKBENCH_AGENT_TOKEN: token, WORKBENCH_PROJECT_CONFIG: project.configPath };
    try {
      withProject({ projectConfig: project.configPath }, () => writeState(`context:${token}`, { agentId: "", cwd: request.config.cwd }));
    } catch (error) {
      // Workbench state is auxiliary to the host lifecycle. If its local
      // store is briefly unavailable, let the Agent start without the
      // optional Workbench bridge rather than creating a half-bound session.
      console.warn("workbench_agent_context_deferred", error instanceof Error ? error.message : String(error));
      try { getMcpGateway().revokeToken(token); } catch {}
      return request;
    }
    // Paseo also copies systemPrompt into mode overrides; keep tool guidance in MCP.
    return { ...request, env: { ...request.env, ...environment }, config: { ...request.config,
      ...mcpConfig,
    } };
  }), server.before("agent.session_open", async ({ request }) => {
    if (request.env?.WORKBENCH_WORKER_WORKSPACE || request.env?.WORKBENCH_REVIEW_ONLY) return unbound(request);
    if (request.purpose !== "interactive") return unbound(request);
    let project;
    try { project = resolveProject({ directory: request.cwd }); } catch { return unregisteredSession(request); }
    try { request = { ...request, env: await bindSessionEnvironment(project, request.cwd, request.env || {}) }; }
    catch { request = unbound(request); }
    try {
      const local = localSkillInstructions(project,request.cwd);
      if (local.length) {
        const appended = (request as SessionOpen).appendSystemPrompt || [];
        request = { ...request, appendSystemPrompt: [...new Set([...appended, ...local])] } as SessionOpen;
      }
    } catch (error) { console.warn('workbench_local_skill_unavailable',error instanceof Error ? error.message : String(error)); }
    if (!bridgeEnabled(project.configPath)) return request;
    try {
      return await withProject({ projectConfig: project.configPath }, async () => {
        let token = request.env?.WORKBENCH_AGENT_TOKEN;
        const runtimeMcp = (request as SessionOpen).mcpServers;
        const attachAtOpen = !token && runtimeMcp !== undefined;
        if (!token && !attachAtOpen) return request;
        const currentSession = readState<{ token: string }>(`session:${request.agentId}`);
        if (attachAtOpen) {
          const prior = currentSession && readState<AgentIdentity>(`context:${currentSession.token}`);
          // Only the host's exact Agent/cwd binding may be recovered. Never
          // borrow another session's identity based on a shared directory.
          if (prior && (prior.agentId !== request.agentId || prior.cwd !== request.cwd || prior.workspaceId)) return request;
          token = prior ? currentSession!.token : randomUUID();
          if (!prior) writeState(`context:${token}`, { agentId: request.agentId, cwd: request.cwd });
        }
        // Bind the exact create-time token, never match concurrent creations by cwd.
        if (!token) return request;
        const pending = readState<AgentIdentity>(`context:${token}`);
        // A lost or mismatched Workbench record disables the optional bridge
        // for this session. It must not prevent the host from opening it.
        if (!pending || pending.revoked && currentSession?.token !== token || pending.cwd !== request.cwd || pending.agentId && pending.agentId !== request.agentId) {
          try { getMcpGateway().revokeToken(token); } catch {}
          console.warn("workbench_agent_context_unavailable", "agent_context_changed");
          return request;
        }
        // The host merges runtime contributions with saved Agent configuration.
        // A create-time token already has its saved MCP entry: adding another
        // runtime entry would collide or expose the same tools twice.
        const mcpConfig = !attachAtOpen ? undefined : sessionMcpConfiguration({mcpServers: runtimeMcp},
          await mcpGatewayConfig(project.configPath, token, "interactive", undefined, { waitForReady: false }));
        migrateLegacyProjectMcp(project, request.cwd);
        const prior = readState<{ token: string }>(`session:${request.agentId}`);
        if (prior && prior.token !== token) writeState(`context:${prior.token}`, { agentId: request.agentId, cwd: request.cwd, revoked: true });
        writeState(`context:${token}`, { ...pending, agentId: request.agentId, cwd: request.cwd });
        writeState(`session:${request.agentId}`, { token });
        let skillEnabled=false;
        try{skillEnabled=await bindWorkspaceSkills(project,request.cwd,request.agentId);}
        catch(error){console.warn('workbench_skill_unavailable',error instanceof Error?error.message:String(error));}
        let centralSkillPaths: string[] = [];
        if (extensions) {
          try { centralSkillPaths = await bindCommunicationsSkills(project, request.cwd, request.agentId, extensions); }
          catch (error) { console.warn('workbench_communications_skill_unavailable', error instanceof Error ? error.message : String(error)); }
        }
        const skillGateway=skillEnabled || centralSkillPaths.length ? await mcpGatewayConfig(project.configPath,token,'interactive',undefined,{waitForReady:false}) : undefined;
        const environment={...(request.env||{})};delete environment.WORKBENCH_SKILL_GATEWAY;
        const sharedSkills=new ProjectSkills(project);
        const instructions = [
          ...(skillEnabled && sharedSkills.read().enabled ? [sharedSkills.instructions()] : []),
          ...centralSkillPaths.map(path => '区域共享 Skill：按需读取 ' + JSON.stringify(path) + '。使用当前会话的工作目录调用其中的宿主工具。'),
        ];
        const appended=(request as SessionOpen).appendSystemPrompt||[];
        return { ...request,
          ...(mcpConfig || {}),
          ...(instructions.length ? { appendSystemPrompt: [...new Set([...appended, ...instructions])] } : {}),
          env: { ...environment, ...(skillGateway ? {WORKBENCH_SKILL_GATEWAY:JSON.stringify(skillGateway)} : {}), WORKBENCH_AGENT_ID: request.agentId, WORKBENCH_AGENT_TOKEN: token, WORKBENCH_PROJECT_CONFIG: project.configPath },
        };
      });
    } catch (error) {
      // Storage/identity bookkeeping is best effort at the host lifecycle
      // boundary. The MCP bridge will fail closed until a later session event
      // can bind it again.
      console.warn("workbench_agent_context_deferred", error instanceof Error ? error.message : String(error));
      return request;
    }
  })];
  server.handle(agentContextQuery, (input, context) => withProject(input, async () => {
    const session = readState<{ token: string }>(`session:${input.agentId}`);
    if (!session) return { ok: true, available: false as const, reason: "not_injected" as const };
    const identity = await liveAgentIdentity(session.token, context.paseo);
    if (!identity) return { ok: true, available: false as const, reason: "mismatched" as const };
    if (identity.agentId !== input.agentId) return { ok: true, available: false as const, reason: "mismatched" as const };
    return { ok: true, available: true as const, reason: "ready" as const };
  }));
  function rememberTitle(agent: {id:string;cwd:string;title:string|null}) {
    if (!agent.title) return;
    try { withProject({directory:agent.cwd}, () => {
      const session=readState<{token:string}>(`session:${agent.id}`);
      if (!session) return;
      const identity=readState<AgentIdentity & {title?:string}>(`context:${session.token}`);
      if (identity?.agentId===agent.id && identity.cwd===agent.cwd && !identity.revoked && identity.title!==agent.title) writeState(`context:${session.token}`,{...identity,title:agent.title});
    }); } catch { /* Optional display metadata never blocks a turn. */ }
  }
  cleanups.push(server.on("agent.turn_started", event => { rememberTitle(event.agent); sessionChanged(); }));
  cleanups.push(server.on("agent.turn_ended", () => { sessionChanged(); }));
  cleanups.push(server.on("agent.archived", async (event, context) => {
    for (const project of registeredProjects()) withProject({ projectConfig: project.configPath }, () => {
      const session = readState<{ token: string }>(`session:${event.agent.id}`);
      if (session) {
        writeState(`context:${session.token}`, { ...readState<AgentIdentity>(`context:${session.token}`), agentId: event.agent.id, cwd: event.agent.cwd, revoked: true });
        getMcpGateway().revokeToken(session.token);
      }
    });
    sessionChanged();
  }));
  return () => { cleanups.forEach((cleanup) => cleanup()); };
}
