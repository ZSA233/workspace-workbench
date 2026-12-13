import { archivePublicUrl, type ServiceConnection } from './extensions.ts';
import type { ArchiveGroup, WatchedGroup } from './extensions/project-communications/topics.ts';

function robotSettingsUrl(connection: ServiceConnection | undefined, target: Record<string,string>) {
  const url = archivePublicUrl(connection?.publicUrl || connection?.endpoint);
  if (!url || url.search || url.hash) return;
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  url.search = new URLSearchParams({ settings: 'robot', library: connection?.libraryId || 'default', ...target }).toString();
  return url.href;
}

export function groupSettingsUrl(connection: ServiceConnection | undefined, group: WatchedGroup) {
  return robotSettingsUrl(connection, { sourceId: group.sourceId, channelId: group.channelId });
}

export function tableSettingsUrl(connection: ServiceConnection | undefined, bindingId: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(bindingId)) return;
  return robotSettingsUrl(connection, { bindingId });
}

export function groupPolicyLabel(group?: ArchiveGroup) {
  if (!group) return '未配置群助手';
  const mode = group.topicMode ?? (group.autoDiscover ? group.discoveryAction || 'investigate' : 'off');
  const replies = group.mentionReplies ?? (group.enabled || group.replyMode === 'restrained');
  const policy = group.accessPolicy;
  const parts = [{ off: '不自动建题', collect: '自动收集', investigate: '自动调查' }[mode],
    replies ? '回复 @' : '不回复 @', '工具 ' + (group.allowedTools?.length || 0)];
  if (policy?.skillGrants?.length) parts.push('共享技能 ' + policy.skillGrants.length);
  if (policy?.agentOverrides?.length) parts.push('独立授权 ' + policy.agentOverrides.length);
  return parts.join(' · ');
}
