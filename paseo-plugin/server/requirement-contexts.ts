import { z } from 'zod';
import type { ArchiveMessage } from '../shared/extensions/project-communications/topics.ts';
import { assetIsMessageAttachment, senderName, messageText } from '../shared/extensions/project-communications/topics.ts';
import type {
  ContextMessage,
  RequirementSource,
  RequirementAsset,
} from '../shared/extensions/project-communications/requirements.ts';
import { requirementHash as hash } from './requirement-copies.ts';

const part = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => value !== '.' && value !== '..' && !/[\u0000-\u001f]/.test(value));
const envelopes = z.object({
  items: z.array(
    z.object({
      id: part,
      sourceId: part,
      sourceAccountId: part,
      channelId: part,
      anchorId: part,
      messages: z.array(z.custom<ArchiveMessage>((v) => Boolean(v && typeof v === 'object'))).max(500),
    }),
  ),
  hasMore: z.boolean().optional(),
  nextCursor: z.string().max(8192).nullish(),
});

// A record authorization covers its captured evidence, never arbitrary group messages.
export async function requirementContexts(page: (cursor?: string) => Promise<unknown>, source: RequirementSource) {
  const messages: ContextMessage[] = [],
    assets: RequirementAsset[] = [];
  const seen = new Set<string>(),
    cursors = new Set<string>();
  let cursor: string | undefined;
  // Follow only explicit continuations. Never interpret the service cursor as
  // an offset or append new contexts to an already selected copy.
  let bytes = 0;
  do {
    const data = envelopes.parse(await page(cursor));
    bytes += Buffer.byteLength(JSON.stringify(data));
    if (bytes > 12 * 1024 * 1024) throw Error('service_response_too_large');
    cursor = data.hasMore ? (data.nextCursor ?? undefined) : undefined;
    if (data.hasMore && (!cursor || cursors.has(cursor) || !data.items.length))
      throw Error('requirement_context_cursor_invalid');
    if (cursor) cursors.add(cursor);
    for (const item of data.items) {
      const { sourceId, sourceAccountId, channelId, anchorId } = item;
      if (sourceId !== source.sourceId || sourceAccountId !== source.sourceAccountId)
        throw Error('requirement_context_denied');
      for (const m of item.messages) {
        if (
          (m.sourceId && m.sourceId !== sourceId) ||
          (m.sourceAccountId && m.sourceAccountId !== sourceAccountId) ||
          (m.channelId && m.channelId !== channelId)
        )
          throw Error('requirement_context_denied');
        const id = part.parse(m.id),
          version = part.parse(m.version);
        const key = hash(JSON.stringify([sourceId, sourceAccountId, channelId, id, version]));
        if (seen.has(key)) continue;
        seen.add(key);
        messages.push({
          key,
          id,
          version,
          sourceId,
          sourceAccountId,
          channelId,
          anchorId,
          contextId: item.id,
          createdAt: m.createdAt || 0,
          sender: senderName(m),
          senderId: m.senderId,
          text: messageText(m) || '',
        });
        for (const asset of (m.assets || []).filter(assetIsMessageAttachment)) {
          const resourceId = part.parse(asset.id);
          const mime = asset.mimeType || 'application/octet-stream';
          assets.push({
            id: hash(JSON.stringify([source.fingerprint, item.id, key, resourceId])),
            messageKey: key,
            contextId: item.id,
            resourceId,
            fieldId: 'context',
            name: asset.name || '附件',
            state: asset.state,
            mimeType: mime === 'image' ? 'image/png' : mime === 'video' ? 'video/mp4' : mime,
            size: asset.size,
            sha256: asset.sha256 || undefined,
          });
        }
      }
    }
  } while (cursor);
  return { messages: messages.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)), assets };
}
