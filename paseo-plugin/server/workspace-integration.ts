import type { PaseoApi } from '@getpaseo/client';
import type { PluginServerContext } from '@getpaseo/plugin/server';
import { integrationExperimentEnabled } from './integration-experiment.mjs';
import { workspaceIntegration, type IntegrationRecord, type IntegrationSession, type IntegrationSource } from '../shared/workspace-integration.ts';
import { workspaceInstanceKey } from '../shared/workspace-lineage.ts';
import type { z } from 'zod';
import { liveAgentIdentity } from './agent-identity.ts';
import { actualPlanningState } from './session-planning.ts';
import { allAgentBindings } from './legacy-session-links.ts';
import { publicTimeline } from './public-session-history.ts';
import { currentProject, resolveProject, withProject } from './projects.ts';
import { queryObserver } from './observer.ts';
import { OrganizerStore } from './organizer/storage.ts';
import { activeWorkspaceTasks } from './workspace-lifecycle.ts';
import { withWorkspaceScope } from './workspace-scope.ts';
import type { HostConnection } from './host-connection.ts';
import type { AgentContext } from './session-context.ts';
import { WorkbenchError } from './backend/storage.ts';
import type { ObserverResponse } from '../shared/observer.ts';

type Input = z.infer<typeof workspaceIntegration.input>;
type Read = typeof queryObserver;
const writes = new Set(['start', 'continue', 'apply', 'write-file']);
function fail(code: string, message: string): never { throw new WorkbenchError(code, message); }

async function caller(input: Input, paseo: PaseoApi): Promise<IntegrationSession> {
  const identity = input.token ? await liveAgentIdentity(input.token, paseo) : null;
  if (input.token && !identity) fail('integration_identity_unavailable', '当前 MCP 会话身份无效');
  const agentId = identity?.agentId || input.agentId;
  if (agentId) {
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
    if (!agent || agent.archivedAt || !agent.workspaceId || resolveProject({ directory: agent.cwd }).configPath !== currentProject()!.configPath) fail('integration_identity_unavailable', '当前会话不属于此项目或已不可用');
    if (writes.has(input.action) && actualPlanningState(agent!) !== 'execute') fail('integration_execution_required', '请在宿主确认执行模式后使用实验合并；Workbench 不切换会话模式');
    if (writes.has(input.action) && agent!.pendingPermissions?.length) fail('integration_permission_pending', '请先处理当前会话的权限请求');
    return { agentId: agent!.id, hostWorkspaceId: agent!.workspaceId!, name: agent!.title || agent!.id };
  }
  // An explicit button in a native Workspace panel is a user operation. MCP
  // never receives this field and must always carry its live Agent identity.
  if (!input.hostWorkspaceId) fail('integration_identity_unavailable', '请在项目会话或其 Workspace 面板打开此入口');
  const native = await paseo.workspaces.ref(input.hostWorkspaceId!).refresh();
  if (!native || (native as any).archivedAt || resolveProject({ directory: native!.workspaceDirectory }).configPath !== currentProject()!.configPath) fail('integration_identity_unavailable', '宿主工作区身份不可用');
  return { agentId: '', hostWorkspaceId: native!.id, name: native!.title || native!.id };
}

async function sourceSessions(input: Input, paseo: PaseoApi, read: Read) {
  const bindings = allAgentBindings(), ledger = new OrganizerStore(currentProject()!).read();
  const output: Record<string, IntegrationSession[]> = {};
  for (const source of input.sources || []) {
    const response = await read({ method: 'workspace.detail', params: { workspaceId: source.id } });
    if (!response.ok) fail(response.error?.code || 'integration_source_unavailable', response.error?.message || '来源工作区不可用');
    const row = (response.result as any)?.workspace;
    if (!row || workspaceInstanceKey(row) !== source.instanceKey) fail('integration_workspace_changed', '来源工作区实例已变化');
    const candidates = new Set<string>([row.creator?.agentId, ...bindings.filter(b => b.workspaceId === source.id).map(b => b.agentId)].filter(Boolean));
    for (const target of Object.values(ledger.targets)) if (target.workspaceLinks?.[source.instanceKey]?.included && target.workspaceLinks[source.instanceKey].workspaceId === source.id) for (const id of target.agentIds) candidates.add(id);
    if (candidates.size > 64) fail('integration_session_limit', '来源会话超过 64 个，请先核对关联');
    const sessions: IntegrationSession[] = [];
    for (const id of candidates) {
      const agent = (await paseo.agents.ref(id).refresh())?.agent;
      // Archived histories are valid provenance. No resume, rebind or messages.
      if (!agent?.workspaceId) continue;
      const binding = bindings.find(b => b.workspaceId === source.id && b.agentId === id);
      if (binding && (binding.cwd !== agent.cwd || binding.paseoWorkspaceId !== agent.workspaceId)) continue;
      if (resolveProject({ directory: agent.cwd }).configPath !== currentProject()!.configPath) continue;
      sessions.push({ agentId: id, hostWorkspaceId: agent.workspaceId, name: agent.title || id });
    }
    output[source.instanceKey] = sessions;
  }
  return output;
}

/** Transport stays thin; all Git writes and receipts belong to the Node backend. */
export async function handleIntegration(input: Input, context: { paseo: PaseoApi }, read: Read = queryObserver, tasks = activeWorkspaceTasks): Promise<ObserverResponse> {
  try {
    if (writes.has(input.action) && !integrationExperimentEnabled()) fail('integration_disabled', '实验合并默认关闭；请在 Workbench 自己的 experiments.json 中开启，无需重启 Paseo');
    if (input.action === 'capabilities') return { ok: true, result: { enabled: integrationExperimentEnabled(), protocol: 1 } };
    const actor = await caller(input, context.paseo);
    const backend = (request: Record<string, unknown>, sessions?: Record<string, IntegrationSession[]>) => read({ method: 'integration.request', params: { request, actor, sessions } });
    if (input.action === 'history') {
      const response = await backend({ ...input, action: 'history' }); if (!response.ok) return response;
      const sources = (response.result as { sources: IntegrationSource[] }).sources;
      if (!input.sourceAgentId) return { ok: true, result: { sources } };
      const source = sources.flatMap(s => s.sessions).find(s => s.agentId === input.sourceAgentId);
      if (!source) fail('integration_history_denied', '此会话不在本次来源关联中');
      const handle = context.paseo.agents.ref(source!.agentId), agent = (await handle.refresh())?.agent;
      if (!agent || agent.workspaceId !== source!.hostWorkspaceId) fail('integration_history_unavailable', '原会话已删除或宿主不再提供历史；来源关联仍保留');
      const page = await handle.timeline.refetch({ limit: input.limit, direction: input.cursor ? 'before' : 'tail', ...(input.cursor ? { cursor: input.cursor } : {}) });
      if (page.error || page.staleCursor || page.gap) fail('integration_history_unavailable', page.error || '会话历史已变化，请重新读取');
      const result = publicTimeline([...page.entries].reverse()), last = result.items.at(-1);
      return { ok: true, result: { source, archived: Boolean(agent.archivedAt), ...result, nextCursor: result.truncated && typeof last?.seq === 'number' ? { epoch: page.epoch, seq: last.seq } : page.startCursor, hasMore: result.truncated || page.hasOlder } };
    }
    if (input.action === 'start' || input.action === 'apply') {
      const record = input.action === 'apply' ? await backend({ action: 'status', operationId: input.operationId }) : null;
      if (record && !record.ok) return record;
      const targetId = input.workspaceId || (record?.result as IntegrationRecord | undefined)?.workspaceId;
      if (!targetId) fail('integration_input_missing', '需要目标工作区');
      return await withWorkspaceScope(targetId!, async () => {
        const active = await tasks(targetId!, context as AgentContext);
        if (active.error) return { ok: false, error: active.error };
        if (active.tasks.length) fail('integration_target_busy', '目标有正在执行的任务、文件操作或审核，请结束后再合并；不会自动停止原流程');
        // Re-read host mode after waiting for the scope lock, immediately before dispatch.
        const sessions = input.action === 'start' ? await sourceSessions(input, context.paseo, read) : undefined;
        await caller(input, context.paseo);
        return backend(input, sessions);
      });
    }
    return await backend(input);
  } catch (error) {
    return { ok: false, error: { code: (error as any).code || 'integration_failed', message: error instanceof Error ? error.message : String(error) } };
  }
}

export function registerWorkspaceIntegration(server: PluginServerContext, host: HostConnection) {
  server.handle(workspaceIntegration, input => {
    if (input.action === 'capabilities') return Promise.resolve({ ok: true, result: { enabled: integrationExperimentEnabled(), protocol: 1 } });
    return withProject(input, () => host.run(paseo => handleIntegration(input, { paseo }), !writes.has(input.action)));
  });
}
