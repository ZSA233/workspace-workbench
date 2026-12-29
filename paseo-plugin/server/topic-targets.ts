import type { PaseoAgent, PaseoWorkspace } from '@getpaseo/client';
import { realpathSync } from './io/fs.ts';
import { basename, sep } from 'node:path';
import type { AgentContext } from './session-context.ts';
import type { ProjectRoute } from './projects.ts';
import type { MaterialReference } from '../shared/material-reference.ts';
import type { TopicTarget } from '../shared/extensions/project-communications/topics.ts';
import { allAgentBindings } from './legacy-session-links.ts';
import { resolveProject, withProject } from './projects.ts';
import { actualPlanningState } from './session-planning.ts';
import { digest } from './session-state.ts';
import { resolveArtifactReference, resolvedArtifactImageAttachments, storedArtifactFileAttachment } from './artifacts.ts';
import { reserveTopicChatMedia } from './backend/chat-media.ts';

export type TopicSessionIdentity = { agentId: string; cwd: string; hostWorkspaceId: string };
function inside(root: string, path: string) {
  try { const base = realpathSync(root), target = realpathSync(path); return target === base || target.startsWith(base + sep); }
  catch { return false; }
}
function eligible(route: ProjectRoute, agent: PaseoAgent) {
  if (agent.archivedAt || typeof agent.cwd !== 'string' || /review|workspace-worker/.test(agent.labels?.['workspace-workbench.role'] || '')) return false;
  if (!route.routing) return inside(route.sourceRoot, agent.cwd);
  if (![route.routing.area, route.treesRoot, ...route.routing.linked].some(root => inside(root, agent.cwd))) return false;
  try { return resolveProject({directory:agent.cwd}).configPath === route.configPath; }
  catch { return false; }
}

async function withWorkspaceTitles(context: AgentContext, targets: TopicTarget[]): Promise<TopicTarget[]> {
  const remaining = new Set(targets.flatMap(target => target.hostWorkspaceId ? [target.hostWorkspaceId] : []));
  const workspaces = new Map<string, Pick<PaseoWorkspace, 'title' | 'name'>>();
  let cursor: string | undefined;
  const cursors = new Set<string>();
  for (let page = 0; remaining.size && page < 5; page++) {
    const value = await context.paseo.workspaces.list({ page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const workspace of value.entries) {
      if (!remaining.delete(workspace.id)) continue;
      workspaces.set(workspace.id, { title: workspace.title, name: workspace.name });
    }
    if (!remaining.size || !value.pageInfo.hasMore) break;
    cursor = value.pageInfo.nextCursor || undefined;
    if (!cursor || cursors.has(cursor) || page === 4) throw Error('topic_targets_incomplete');
    cursors.add(cursor);
  }
  return targets.map(target => {
    const workspace = workspaces.get(target.hostWorkspaceId || '');
    // Paseo's sidebar rename belongs to the Workspace, not the Agent snapshot.
    // Keep the Agent title searchable without changing any delivery identity.
    const title = workspace?.title?.trim() || target.title || workspace?.name;
    return { ...target, ...(title ? { title } : {}),
      ...(target.title && target.title !== title ? { sessionTitle: target.title } : {}) };
  });
}

export async function topicTargets(route: ProjectRoute, context?: AgentContext): Promise<TopicTarget[]> {
  const bindings = withProject({ projectConfig: route.configPath }, () => allAgentBindings());
  const bound = bindings.map(item => ({ id: 'workspace:' + item.workspaceId, kind: 'workspace' as const,
    workspaceId: item.workspaceId, agentId: item.agentId, hostWorkspaceId: item.paseoWorkspaceId, cwd: item.cwd }));
  if (!context) return bound;
  const result: TopicTarget[] = [], seen = new Set<string>(), observed = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 5; page++) {
    const value = await context.paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 100, ...(cursor ? { cursor } : {}) } });
    for (const { agent } of value.entries) {
      observed.add(agent.id);
      const binding = bound.find(item => item.agentId === agent.id);
      if (binding && (binding.cwd !== agent.cwd || binding.hostWorkspaceId !== agent.workspaceId)) continue;
      if (seen.has(agent.id) || (!binding && !eligible(route, agent)) || agent.archivedAt) continue;
      seen.add(agent.id);
      result.push({ ...(binding || { id: 'session:' + agent.id, kind: 'session' as const, workspaceId: agent.workspaceId || '', agentId: agent.id,
        cwd: agent.cwd, hostWorkspaceId: agent.workspaceId || '' }),
        title: agent.title || (agent.provider + ' · ' + basename(agent.cwd)), provider: agent.provider, model: agent.runtimeInfo?.model || agent.model || undefined,
        thinkingOptionId:agent.runtimeInfo?.thinkingOptionId||agent.thinkingOptionId||undefined,
        permissionLabel:agent.availableModes?.find(mode=>mode.id===agent.currentModeId)?.label||agent.currentModeId||undefined,status: agent.status });
    }
    if (!value.pageInfo.hasMore) break;
    cursor = value.pageInfo.nextCursor || undefined;
    if (!cursor || page === 4) throw Error('topic_targets_incomplete');
  }
  // Keep legacy bindings visible during host-directory lag; delivery still
  // rechecks their live identity through the existing session owner.
  return withWorkspaceTitles(context, [...result, ...bound.filter(item => !observed.has(item.agentId))]);
}

export async function assertTopicSession(route: ProjectRoute, context: AgentContext, target: TopicSessionIdentity) {
  const agent = (await context.paseo.agents.ref(target.agentId).refresh())?.agent;
  if (!agent || !eligible(route, agent) || agent.cwd !== target.cwd || (agent.workspaceId || '') !== target.hostWorkspaceId) throw Error('topic_target_changed');
  return { agent, planningState: actualPlanningState(agent) };
}

export function topicMessageId(id: string, target: TopicSessionIdentity) { return digest({ kind: 'archive-topic-session', id, agentId: target.agentId }); }
export async function deliverTopicSession(route: ProjectRoute, context: AgentContext, target: TopicSessionIdentity,
  value: { id: string; text: string; dispatchText?: string; references: MaterialReference[] }, beforeSend?: () => void) {
  return withProject({ projectConfig: route.configPath }, async () => {
    await assertTopicSession(route, context, target);
    const assets = value.references.map(reference => resolveArtifactReference(reference, { repositories: [] }));
    const id = topicMessageId(value.id, target);
    beforeSend?.();
    await reserveTopicChatMedia(target.agentId, id);
    await assertTopicSession(route,context,target);
    beforeSend?.();
    try {
      // Sending a supplement preserves the session's current planning/permission mode.
      const options = { messageId: id, activeTurnBehavior: 'steer' as const, images: resolvedArtifactImageAttachments(assets),
        attachments: assets.filter(asset => !asset.mimeType.startsWith('image/')).map(asset => storedArtifactFileAttachment(asset.assetId)) };
      await context.paseo.agents.ref(target.agentId).send(value.dispatchText || value.text, options);
      return { delivery: 'accepted', messageId: id };
    } catch { return { delivery: 'uncertain', messageId: id }; }
  });
}

export async function topicSessionReceipt(route: ProjectRoute, context: AgentContext, target: TopicSessionIdentity, id: string) {
  await assertTopicSession(route, context, target);
  const expected = topicMessageId(id, target);
  const page = await context.paseo.agents.ref(target.agentId).timeline.refetch({ limit: 100 });
  const accepted = !page.error && page.entries.some(entry => entry.item.type === 'user_message'
    && (entry.item.messageId === expected || entry.item.clientMessageId === expected));
  return { delivery: accepted ? 'accepted' : 'uncertain', messageId: expected };
}
