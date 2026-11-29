import { bindSessionEnvironment, bindSessionRuntime } from './session-environment.ts';
import { sessionChanged } from "./session-observation.ts";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { PluginBeforeRequests, PluginServerContext } from "@getpaseo/plugin/server";
import { registeredProjects, resolveProject, withProject } from "./projects.ts";
import { readState, writeState, digest } from "./orchestration-state.ts";
import { agentContextQuery } from "../shared/handoff.ts";
import { orchestrationRpc } from "../shared/orchestration.ts";
import { orchestrate } from "./orchestrator.ts";
import { liveAgentIdentity, type AgentIdentity } from "./agent-identity.ts";
import { allAgentBindings, getAgentBinding, putAgentBinding, type AgentBinding } from "./agent-store.ts";
import { getMcpGateway, mcpGatewayConfig } from "./mcp-gateway.ts";
import { claimSessionRecovery } from "./session-recovery/current.ts";
import { migrateLegacyProjectMcp, sessionMcpConfiguration } from './mcp-configuration.ts';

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
};

export function registerAgentIntegration(server: PluginServerContext, currentApi?: () => Promise<import("@getpaseo/client").PaseoApi>): () => void {
  let api: import("@getpaseo/client").PaseoApi | null = null;
  const cleanups = [server.before("agent.create", async ({ request }) => {
    if (request.env?.WORKBENCH_WORKER_WORKSPACE || request.env?.WORKBENCH_REVIEW_ONLY) return request;
    let project;
    try { project = resolveProject({ directory: request.config.cwd }); } catch { return request; }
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
    if (request.env?.WORKBENCH_WORKER_WORKSPACE || request.env?.WORKBENCH_REVIEW_ONLY) return request;
    if (request.purpose !== "interactive") return request;
    try { const project=resolveProject({directory:request.cwd}); request={...request,env:await bindSessionEnvironment(project,request.cwd,request.env || {})}; } catch {}
    let project;
    try { project = resolveProject({ directory: request.cwd }); } catch { return request; }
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
        writeState(`context:${token}`, { agentId: request.agentId, cwd: request.cwd });
        writeState(`session:${request.agentId}`, { token });
        return { ...request,
          ...(mcpConfig || {}),
          env: { ...(request.env || {}), WORKBENCH_AGENT_ID: request.agentId, WORKBENCH_AGENT_TOKEN: token, WORKBENCH_PROJECT_CONFIG: project.configPath },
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
  server.handle(orchestrationRpc, (input, context) => withProject(input, async () => {
    api = context.paseo;
    const identity = await liveAgentIdentity(input.token, context.paseo);
    if (!identity) throw new Error("agent_context_invalid");
    return orchestrate(input.action, input.request, identity.agentId, context);
  }));
  server.handle(agentContextQuery, (input, context) => withProject(input, async () => {
    const session = readState<{ token: string }>(`session:${input.agentId}`);
    if (!session) return { ok: true, available: false as const, reason: "not_injected" as const };
    const identity = await liveAgentIdentity(session.token, context.paseo);
    if (!identity) return { ok: true, available: false as const, reason: "mismatched" as const };
    if (identity.agentId !== input.agentId) return { ok: true, available: false as const, reason: "mismatched" as const };
    return { ok: true, available: true as const, reason: "ready" as const };
  }));
  // Persist state before notification, and acknowledge only after send succeeds.
  const notificationFlights = new Set<string>();
  async function flush(saved: AgentBinding, context: { paseo: import("@getpaseo/client").PaseoApi }) {
    if (saved.relationship !== "child" || !saved.parentAgentId) return;
    if (notificationFlights.has(saved.agentId)) return;
    notificationFlights.add(saved.agentId);
    try {
      for (const notification of saved.pendingNotifications || []) {
        // Paseo's default send interrupts the current turn. The transport
        // supports steer, although the facade's options type is narrower.
        const options = { messageId: notification.key, activeTurnBehavior: "steer" as const };
        await context.paseo.agents.ref(saved.parentAgentId).send(notification.message, options);
        const latest = getAgentBinding(saved.workspaceId);
        if (latest?.agentId === saved.agentId) putAgentBinding({ ...latest, lastNotificationKey: notification.key, pendingNotifications: latest.pendingNotifications?.filter((item) => item.key !== notification.key) });
      }
    } finally { notificationFlights.delete(saved.agentId); }
  }
  async function notify(agentId: string, status: string, eventId: string, context: { paseo: import("@getpaseo/client").PaseoApi }) {
    api = context.paseo;
    for (const project of registeredProjects()) await withProject({ projectConfig: project.configPath }, async () => {
      const saved = allAgentBindings().find((binding) => binding.agentId === agentId);
      if (!saved) return;
      sessionChanged();
      if (saved.relationship !== "child" || !saved.parentAgentId) {
        putAgentBinding({ ...saved, status, updatedAt: new Date().toISOString(), pendingNotifications: [] });
        return;
      }
      const key = digest({ agentId, eventId, status });
      if (saved.lastNotificationKey === key) return;
      const pending = saved.pendingNotifications || [];
      const next = { ...saved, status, updatedAt: new Date().toISOString(), pendingNotifications: pending.some((item) => item.key === key) ? pending : [...pending, { key, message: `[Workspace Workbench] ${saved.workspaceId}: ${status}. Agent ${agentId}. A turn ending does not certify acceptance.` }] };
      putAgentBinding(next);
      await flush(next, context);
    });
  }
  function rememberTitle(agent: {id:string;cwd:string;title:string|null}) {
    if (!agent.title) return;
    try { withProject({directory:agent.cwd}, () => {
      const session=readState<{token:string}>(`session:${agent.id}`);
      if (!session) return;
      const identity=readState<AgentIdentity & {title?:string}>(`context:${session.token}`);
      if (identity?.agentId===agent.id && identity.cwd===agent.cwd && !identity.revoked && identity.title!==agent.title) writeState(`context:${session.token}`,{...identity,title:agent.title});
    }); } catch { /* Optional display metadata never blocks a turn. */ }
  }
  cleanups.push(server.on("agent.turn_started", (event, context) => { rememberTitle(event.agent); return notify(event.agent.id, "running", event.turnId || "started", context); }));
  cleanups.push(server.on("agent.turn_ended", async (event, context) => {
    const recovering = event.outcome.kind === "failed" && await claimSessionRecovery(event.agent.id, event.turnId, event.outcome.error);
    return notify(event.agent.id, recovering ? "waiting-recovery" : event.outcome.kind === "completed" ? "turn-ended" : event.outcome.kind, event.turnId || "ended", context);
  }));
  cleanups.push(server.on("agent.permission_requested", (event, context) => notify(event.agent.id, "permission", digest(event.request), context)));
  cleanups.push(server.on("agent.permission_resolved", (event, context) => notify(event.agent.id, "running", event.requestId, context)));
  // Any next lifecycle event retries pending notifications from the same worker.
  cleanups.push(server.on("agent.archived", async (event, context) => {
    for (const project of registeredProjects()) withProject({ projectConfig: project.configPath }, () => {
      const session = readState<{ token: string }>(`session:${event.agent.id}`);
      if (session) {
        writeState(`context:${session.token}`, { agentId: event.agent.id, cwd: event.agent.cwd, revoked: true });
        getMcpGateway().revokeToken(session.token);
      }
    });
    await notify(event.agent.id, "archived", event.archivedAt, context);
  }));
  let retrying = false;
  const retryTimer = setInterval(() => {
    if (!api && !currentApi || retrying) return;
    retrying = true;
    void (async () => {
      const paseo = currentApi ? await currentApi() : api!;
      for (const project of registeredProjects()) {
        try { await withProject({ projectConfig: project.configPath }, async () => {
          for (const binding of allAgentBindings()) if (binding.pendingNotifications?.length) await flush(binding, { paseo });
        }); } catch { console.warn("workbench_notification_retry_pending"); }
      }
    })().catch(() => { console.warn("workbench_notification_retry_pending"); }).finally(() => { retrying = false; });
  }, 20_000);
  retryTimer.unref();
  return () => { clearInterval(retryTimer); cleanups.forEach((cleanup) => cleanup()); };
}
