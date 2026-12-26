import type { ArchiveAsset, ArchiveMessage } from '../shared/extensions/project-communications/topics.ts';
import { hasForwardedContent, looksForwarded } from '../shared/extensions/project-communications/message-parts.ts';

type Load = <T>(suffix: string) => Promise<T>;
type Original = ArchiveMessage & {
  nativeConversationId?: string;
  attachments?: Array<{ id: string; resourceMessageId?: string; resourceConversationId?: string }>;
};
type Versions = { items: Array<{ version: string; revisionId: string }>; hasMore?: boolean; next?: string };
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

function sameVersion(left: ArchiveMessage, right: ArchiveMessage) {
  return (
    left.id === right.id &&
    left.version === right.version &&
    left.sourceId === right.sourceId &&
    left.channelId === right.channelId &&
    left.sourceAccountId === right.sourceAccountId &&
    (!left.archiveId || left.archiveId === right.archiveId)
  );
}

async function exactOriginal(message: ArchiveMessage, load: Load): Promise<Original | undefined> {
  const path = 'messages/' + encodeURIComponent(message.id);
  try {
    const current = await load<Original>(path);
    if (sameVersion(message, current)) return current;
    if (
      current.id !== message.id ||
      current.channelId !== message.channelId ||
      current.sourceId !== message.sourceId ||
      current.sourceAccountId !== message.sourceAccountId
    )
      return;
    let before: string | undefined;
    for (let page = 0; page < 3; page++) {
      const versions = await load<Versions>(
        path + '/versions' + (before ? '?before=' + encodeURIComponent(before) : ''),
      );
      const item = versions.items.find((item) => item.version === message.version);
      if (item) {
        const saved = await load<{ message: Original }>(path + '/versions/' + encodeURIComponent(item.revisionId));
        if (saved.message && sameVersion(message, saved.message)) return saved.message;
        break;
      }
      if (!versions.hasMore || !versions.next || versions.next === before) break;
      before = versions.next;
    }
  } catch {
    /* Keep the visible snapshot if the original is unavailable. */
  }
}

function markQuoted(message: ArchiveMessage, original: Original, assets: ArchiveAsset[]) {
  if (
    !message.replyTo ||
    original.replyTo !== message.replyTo ||
    !original.externalMessageId ||
    (message.externalMessageId && message.externalMessageId !== original.externalMessageId)
  )
    return assets;
  const quoted = new Set(
    (original.attachments || [])
      .filter(
        (asset) =>
          asset.resourceMessageId === message.replyTo &&
          asset.resourceMessageId !== original.externalMessageId &&
          (!asset.resourceConversationId || asset.resourceConversationId === original.nativeConversationId),
      )
      .map((asset) => asset.id),
  );
  return assets.map((asset) =>
    asset.role === undefined && quoted.has(asset.id) ? { ...asset, role: 'quote' as const } : asset,
  );
}

/** Resolve a sparse projection once. Rendering, legacy attachments and quote
 * ownership must all refer to the same saved message and version. */
export async function enrichMessageContent(
  message: ArchiveMessage,
  load: Load,
  isOriginal = false,
): Promise<ArchiveMessage> {
  const forward = looksForwarded(message) && !hasForwardedContent(message);
  const reply = Boolean(message.replyTo && !message.replyPreview);
  let assets = (message.assets || []).filter((asset) => asset.kind !== 'avatar');
  const missing = !assets.length && /\[(?:视频|图片|媒体|附件|文件)消息\]/.test(message.text || '');
  const roles = message.replyTo && assets.some((asset) => asset.role === undefined);
  if (forward || reply || missing || roles) {
    const original: Original | undefined = isOriginal ? message : await exactOriginal(message, load);
    if (original) {
      const sameReply = reply && message.replyTo === original.replyTo;
      if (forward || sameReply || missing) {
        const registered = (original.assets || []).filter((asset) => asset.kind !== 'avatar');
        const byId = new Map(registered.map((asset) => [asset.id, asset]));
        const existing = new Set(assets.map((asset) => asset.id));
        assets = assets.map((asset) => ({
          ...asset,
          ...byId.get(asset.id),
          ...(asset.role ? { role: asset.role } : {}),
        }));
        assets.push(...registered.filter((asset) => !existing.has(asset.id)));
      }
      assets = markQuoted(message, original, assets);
      message = {
        ...message,
        ...(forward ? { raw: original.raw, resourcePresentation: original.resourcePresentation } : {}),
        ...(sameReply ? { replyPreview: original.replyPreview } : {}),
      };
    }
  }
  for (const asset of quoteAssets(message)) {
    const index = assets.findIndex((item) => item.id === asset.id);
    if (index < 0) assets.push(asset);
    else if (assets[index].role === undefined) assets[index] = { ...assets[index], role: 'quote' };
  }
  return { ...message, assets };
}

export function quoteAssets(message: ArchiveMessage): ArchiveAsset[] {
  const preview = record(message.replyPreview),
    asset = record(preview.asset);
  if (
    preview.state !== 'ready' ||
    typeof preview.messageId !== 'string' ||
    !preview.messageId ||
    preview.sourceId !== message.sourceId ||
    preview.channelId !== message.channelId ||
    preview.sourceAccountId !== message.sourceAccountId ||
    typeof asset.id !== 'string' ||
    !asset.id ||
    asset.messageId !== preview.messageId ||
    asset.archiveId !== preview.archiveId
  )
    return [];
  return [
    {
      id: asset.id,
      name: typeof asset.name === 'string' ? asset.name : '引用附件',
      state: typeof asset.state === 'string' ? asset.state : 'missing',
      mimeType: typeof asset.mimeType === 'string' ? asset.mimeType : undefined,
      kind: typeof asset.kind === 'string' ? asset.kind : undefined,
      role: 'quote',
    },
  ];
}
