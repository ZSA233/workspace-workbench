import type { AgentContext } from './session-context.ts';
import type { MaterialReference } from '../shared/material-reference.ts';
import { getAgentBinding } from './legacy-session-links.ts';
import { digest, readState, writeState } from './session-state.ts';
import { resolveArtifactReference, resolvedArtifactImageAttachments, storedArtifactFileAttachment } from './artifacts.ts';
import { currentProject, resolveProject } from './projects.ts';
import { withWorkspaceScope } from './workspace-scope.ts';
import { reserveTopicChatMedia } from './backend/chat-media.ts';
type Input = {
    workspaceId: string;
    requestId: string;
    text?: string;
    attachments?: MaterialReference[];
};
async function target(input: Input, context: AgentContext) {
    const binding = getAgentBinding(input.workspaceId);
    if (!binding)
        throw Error('workspace_session_missing');
    const handle = context.paseo.agents.ref(binding.agentId), agent = (await handle.refresh())?.agent;
    if (!agent || agent.archivedAt || agent.cwd !== binding.cwd || agent.workspaceId !== binding.paseoWorkspaceId || /review/.test(agent.labels?.['workspace-workbench.role'] || '') || resolveProject({ directory: agent.cwd }).configPath !== currentProject()!.configPath)
        throw Error('topic_target_changed');
    return { binding, handle };
}
export async function legacyMaterialReceipt(input: Input, context: AgentContext) {
    const { binding, handle } = await target(input, context), key = `session-message:${binding.agentId}:${digest(input.requestId)}`;
    const prior = readState<{
        identity: string;
        delivery: string;
        messageId: string;
    }>(key);
    if (!prior)
        return { delivery: 'unknown', readConfirmed: false as const };
    if (prior.delivery === 'uncertain') {
        const page = await handle.timeline.refetch({ limit: 100 });
        if (!page.error && !page.staleCursor && page.entries.some(e => e.item.type === 'user_message' && (e.item.messageId === prior.messageId || e.item.clientMessageId === prior.messageId))) {
            prior.delivery = 'accepted';
            writeState(key, prior);
        }
    }
    return { delivery: prior.delivery, messageId: prior.messageId, readConfirmed: false as const };
}
export function deliverLegacyMaterials(input: Input, context: AgentContext, beforeSend: () => void = () => { }) {
    return withWorkspaceScope(input.workspaceId, () => send(input, context, beforeSend));
}
async function send(input: Input, context: AgentContext, beforeSend: () => void) {
    const { binding, handle } = await target(input, context), key = `session-message:${binding.agentId}:${digest(input.requestId)}`;
    const identity = digest({ text: input.text, attachments: input.attachments || [], behavior: 'steer' }), prior = readState<{
        identity: string;
    }>(key);
    if (prior) {
        if (prior.identity !== identity)
            throw Error('message_request_conflict');
        return legacyMaterialReceipt(input, context);
    }
    const assets = (input.attachments || []).map(ref => resolveArtifactReference(ref, { repositories: [] }));
    const messageId = digest({ agentId: binding.agentId, requestId: input.requestId });
    await reserveTopicChatMedia(binding.agentId, messageId);
    await target(input, context);
    beforeSend();
    const record = { identity, messageId, delivery: 'uncertain' };
    writeState(key, record);
    try {
        const options = { messageId, activeTurnBehavior: 'steer' as const, images: resolvedArtifactImageAttachments(assets), attachments: assets.filter(a => !a.mimeType.startsWith('image/')).map(a => storedArtifactFileAttachment(a.assetId)) };
        await handle.send(input.text || '请查看所选资料。', options);
        writeState(key, { ...record, delivery: 'accepted' });
        return { delivery: 'accepted', messageId, readConfirmed: false as const };
    }
    catch {
        return { ...record, readConfirmed: false as const };
    }
}
