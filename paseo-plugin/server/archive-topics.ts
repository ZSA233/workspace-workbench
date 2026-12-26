import { createHash } from 'node:crypto';
import type {
  ArchiveAsset,
  ArchiveChannel,
  ArchiveDirectory,
  ArchiveGroup,
  ArchiveMessage,
  ArchiveTopic,
  ArchiveTopicDetail,
  ArchiveTool,
  GroupChatPage,
  TopicAssociation,
  TopicContext,
  TopicPage,
  WatchedGroup,
} from '../shared/extensions/project-communications/topics.ts';
import { assetIsImage, assetIsVideo, groupKey } from '../shared/extensions/project-communications/topics.ts';
import type { CommunicationsConnection } from './communications-connection.ts';
import { MAX_REGISTERED_BYTES, artifactByteLimit } from '../shared/artifact-limits.ts';
import { topicVideoPreview } from './topic-video.ts';
import { MAX_INLINE_VIDEO_BYTES } from '../shared/topic-video.ts';
import { TopicMaterialSnapshots } from './topic-material-snapshots.ts';
import { requirementPreview as filePreview } from './requirement-preview.ts';
import { enrichMessageContent } from './archive-message-content.ts';
import { mapBounded } from './bounded-map.ts';
import { deriveMessageContent } from '../shared/extensions/project-communications/message-parts.ts';

const segment = (value: string) => encodeURIComponent(value);
function topicHeader(topic: ArchiveTopic & TopicAssociation): ArchiveTopic & TopicAssociation {
  const answer: unknown = topic.lastAnswer;
  return {
    id: topic.id,
    title: topic.title,
    question: topic.question,
    issueSummary: topic.issueSummary,
    preview: topic.preview,
    associationState: topic.associationState || 'confirmed',
    associationConfirmation: topic.associationConfirmation,
    associationObservation: topic.associationObservation,
    provisionalReason: topic.provisionalReason,
    pendingMerge: topic.pendingMerge,
    mergedIntoTopicId: topic.mergedIntoTopicId,
    canonicalTopicId: topic.canonicalTopicId,
    runtimeState: topic.runtimeState,
    mergedHistory: topic.mergedHistory?.map(({ id, title, mergedIntoTopicId }) => ({ id, title, mergedIntoTopicId })),
    hasMoreMergedHistory: topic.hasMoreMergedHistory,
    sourceId: topic.sourceId,
    channelId: topic.channelId,
    sourceAccountId: topic.sourceAccountId,
    revision: topic.revision,
    inputRevision: topic.inputRevision,
    status: topic.status,
    category: topic.category,
    updatedAt: topic.updatedAt,
    rootMessageId: topic.rootMessageId,
    summary: topic.summary,
    messageCount: topic.messageCount,
    lastAnswer:
      typeof answer === 'string'
        ? answer
        : typeof answer === 'object' && answer !== null && 'answer' in answer && typeof answer.answer === 'string'
          ? answer.answer
          : '',
  };
}
export class ArchiveTopics {
  readonly connection: CommunicationsConnection;
  readonly snapshots?: TopicMaterialSnapshots;
  private contexts = new Map<string, Promise<TopicContext>>();
  private members = new Map<string, Map<string, ArchiveMessage>>();
  private assetMetadata = new Map<string, Promise<Partial<ArchiveAsset> | undefined>>();
  private originalMetadata = new Map<string, Promise<{ mimeType: string; size?: number } | undefined>>();
  constructor(connection: CommunicationsConnection, snapshots?: TopicMaterialSnapshots) {
    this.connection = connection;
    this.snapshots = snapshots;
  }
  get libraryId() {
    return this.connection.config.libraryId || 'default';
  }
  path(suffix: string, libraryId = this.libraryId) {
    return 'libraries/' + segment(libraryId) + '/' + suffix;
  }
  async directory(libraryId = this.libraryId): Promise<ArchiveDirectory> {
    const [snapshot, groups, tools] = await Promise.all([
      this.connection.archive<{ libraries: ArchiveDirectory['libraries']; channels?: ArchiveChannel[] }>(
        'snapshot?library=' + segment(libraryId) + '&part=directory',
      ),
      this.connection.archive<{ items: ArchiveGroup[] }>(this.path('agent/groups', libraryId)),
      this.connection.archive<{ items: ArchiveTool[]; builtins: ArchiveTool[] }>('agent/tools'),
    ]);
    // Neither model credentials nor run/history payloads cross into the connector UI.
    return {
      libraries: snapshot.libraries,
      channels: (snapshot.channels || []).map((channel) => ({
        ...channel,
        channelId: channel.channelId || channel.id,
      })),
      groups: groups.items || [],
      tools: [...(tools.builtins || []), ...(tools.items || [])].map(
        ({ id, name, description, enabled, builtin, readOnly }) => ({
          id,
          name,
          description,
          enabled,
          builtin,
          readOnly,
        }),
      ),
    };
  }
  watched(): WatchedGroup[] {
    return this.connection.config.watchedGroups || [];
  }
  allows(value: WatchedGroup) {
    return this.watched().some((group) => groupKey(group) === groupKey(value));
  }
  scope(value: WatchedGroup) {
    if (!this.allows(value)) throw Error('topic_outside_project_scope');
  }
  async list(input: {
    query: string;
    group?: WatchedGroup;
    beforeUpdated?: number;
    beforeId?: string;
    limit: number;
  }): Promise<TopicPage> {
    const watched = new Set(this.watched().map(groupKey));
    if (!watched.size) return { items: [], hasMore: false };
    if (input.group) this.scope(input.group);
    const query = new URLSearchParams({ query: input.query, limit: String(input.limit) });
    if (input.group) {
      query.set('sourceId', input.group.sourceId);
      query.set('channelId', input.group.channelId);
    }
    if (input.beforeUpdated) query.set('beforeUpdated', String(input.beforeUpdated));
    if (input.beforeId) query.set('beforeId', input.beforeId);
    const page = await this.connection.archive<TopicPage>(this.path('topics?' + query));
    // Keep the upstream cursor even when a page has no matches in this project's
    // followed groups; the UI must still offer the next page.
    return { ...page, items: (page.items || []).filter((topic) => watched.has(groupKey(topic))).map(topicHeader) };
  }
  private async scopedTopic(id: string) {
    const topic = await this.connection.archive<ArchiveTopicDetail>(this.path('topics/' + segment(id)));
    this.scope(topic);
    for (const message of topic.messages || []) this.sameScope(topic, message);
    return topic;
  }
  async read(id: string, selected?: ReadonlySet<string>): Promise<ArchiveTopicDetail> {
    const topic = await this.scopedTopic(id);
    // Legacy previews need association evidence for their selected members
    // and context anchors only. Scope validation still covers the full page.
    const messages = topic.messages || [];
    return {
      ...topicHeader(topic),
      messages: await this.hydrate(selected ? messages.filter((message) => selected.has(message.id)) : messages),
      messageCount: topic.messageCount,
      hasMoreMessages: topic.hasMoreMessages,
    };
  }
  private async assetInfo(asset: ArchiveAsset): Promise<ArchiveAsset> {
    if (asset.state === 'ready' && asset.mimeType?.includes('/') && asset.mimeType !== 'application/octet-stream')
      return asset;
    const key = JSON.stringify([asset.id, asset.state, asset.mimeType, asset.size, asset.sha256]);
    let pending = this.assetMetadata.get(key);
    if (!pending) {
      pending = this.connection
        .archive<ArchiveAsset>(this.path('assets/' + segment(asset.id) + '/info'))
        .then((info) => {
          if (info.id !== asset.id || (asset.sha256 && info.sha256 && asset.sha256 !== info.sha256)) return;
          // Share only canonical fields. Message-specific roles, material IDs
          // and resource ownership belong to each referring row.
          const patch: Partial<ArchiveAsset> = {};
          for (const field of ['name', 'state', 'mimeType', 'kind', 'error'] as const) {
            if (typeof info[field] === 'string') patch[field] = info[field];
          }
          if (Number.isSafeInteger(info.size) && info.size! >= 0) patch.size = info.size;
          if (typeof info.sha256 === 'string' && /^[a-f0-9]{64}$/.test(info.sha256)) patch.sha256 = info.sha256;
          return patch;
        })
        .catch(() => undefined);
      this.assetMetadata.set(key, pending);
    }
    const patch = await pending;
    if (patch?.state !== 'ready' && this.assetMetadata.get(key) === pending) this.assetMetadata.delete(key);
    return patch ? { ...asset, ...patch } : asset;
  }
  private async resolveAsset(input: ArchiveAsset) {
    const asset = await this.assetInfo(input);
    const video = assetIsVideo(asset);
    const image =
      asset.state === 'ready' &&
      assetIsImage(asset) &&
      (!asset.mimeType?.includes('/') || asset.mimeType === 'application/octet-stream');
    if (!video && !image) return asset;
    const key = JSON.stringify([asset.id, video, asset.sha256, asset.size]);
    let pending = this.originalMetadata.get(key);
    if (!pending) {
      pending = this.connection.metadata(this.originalPath(asset.id)).catch(() => undefined);
      this.originalMetadata.set(key, pending);
    }
    const metadata = await pending;
    if (!metadata?.mimeType.startsWith(video ? 'video/' : 'image/')) {
      if (this.originalMetadata.get(key) === pending) this.originalMetadata.delete(key);
      return video ? { ...asset, kind: 'video' } : asset;
    }
    if (!video) return { ...asset, ...metadata, kind: 'image', state: 'ready' };
    const name =
      !asset.name || asset.name === 'attachment'
        ? metadata.mimeType === 'video/webm'
          ? '视频.webm'
          : metadata.mimeType === 'video/quicktime'
            ? '视频.mov'
            : '视频.mp4'
        : asset.name;
    return { ...asset, ...metadata, name, kind: 'video', state: 'ready' };
  }
  private async hydrate(messages: ArchiveMessage[], originals = false) {
    const rows = await mapBounded(messages, 4, (message) =>
      enrichMessageContent(message, (suffix) => this.connection.archive(this.path(suffix)), originals),
    );
    const jobs = rows.flatMap((message) =>
      message.assets.flatMap((asset, index) => (asset.role === 'quote' ? [] : [{ message, index, asset }])),
    );
    await mapBounded(jobs, 4, async ({ message, index, asset }) => {
      message.assets[index] = await this.resolveAsset(asset);
    });
    return rows.map((message) => {
      const presented = { ...message, workbenchContent: deriveMessageContent(message) };
      return this.snapshots ? this.snapshots.capture(presented) : presented;
    });
  }

  async messages(id: string, offset: number) {
    const topic = await this.scopedTopic(id);
    const page = await this.connection.archive<{ items: ArchiveMessage[]; hasMore: boolean }>(
      this.path('topics/' + segment(id) + '/messages?offset=' + offset),
    );
    for (const message of page.items) this.sameScope(topic, message);
    return { ...page, items: await this.hydrate(page.items) };
  }
  sameScope(topic: WatchedGroup & { sourceAccountId?: string }, message: ArchiveMessage) {
    if (
      message.sourceId !== topic.sourceId ||
      message.channelId !== topic.channelId ||
      (topic.sourceAccountId && message.sourceAccountId !== topic.sourceAccountId)
    )
      throw Error('topic_message_outside_scope');
  }
  private topicKey(topic: ArchiveTopicDetail) {
    return JSON.stringify([
      this.libraryId,
      topic.sourceId,
      topic.channelId,
      topic.sourceAccountId,
      topic.id,
      topic.revision,
      topic.inputRevision,
    ]);
  }
  private async olderMember(topic: ArchiveTopicDetail, id: string) {
    // Verify association from topic headers. Never scan unrelated message pages.
    const query = new URLSearchParams({
      messageId: id,
      sourceId: topic.sourceId,
      channelId: topic.channelId,
      limit: '100',
    });
    const cursors = new Set<string>();
    for (let pageIndex = 0; pageIndex < 10; pageIndex++) {
      const page = await this.connection.archive<TopicPage>(this.path('topics?' + query));
      if (page.items.some((item) => item.id === topic.id)) {
        const original = await this.connection.archive<ArchiveMessage>(this.path('messages/' + segment(id)));
        if (original.id !== id) throw Error('topic_material_reference_invalid');
        this.sameScope(topic, original);
        return original;
      }
      if (!page.hasMore || !page.next) break;
      const cursor = JSON.stringify([page.next.beforeUpdated, page.next.beforeId]);
      if (cursors.has(cursor)) break;
      cursors.add(cursor);
      query.set('beforeUpdated', String(page.next.beforeUpdated));
      query.set('beforeId', page.next.beforeId);
    }
    throw Error('topic_message_not_associated');
  }
  async member(topic: ArchiveTopicDetail, id: string) {
    const key = this.topicKey(topic);
    let cache = this.members.get(key);
    if (!cache) {
      cache = new Map();
      this.members.set(key, cache);
    }
    let found = topic.messages?.find((item) => item.id === id) || cache.get(id);
    if (!found) {
      [found] = await this.hydrate([await this.olderMember(topic, id)], true);
      cache.set(id, found);
    }
    this.sameScope(topic, found);
    return found;
  }
  async context(topicId: string, messageId: string): Promise<TopicContext> {
    const topic = await this.scopedTopic(topicId);
    return this.contextFor(topic, messageId);
  }
  private contextFor(topic: ArchiveTopicDetail, messageId: string): Promise<TopicContext> {
    const key = JSON.stringify([this.topicKey(topic), messageId]);
    let cached = this.contexts.get(key);
    if (!cached) {
      cached = (async () => {
        const anchor = topic.messages?.find((message) => message.id === messageId);
        if (anchor) this.sameScope(topic, anchor);
        else await this.olderMember(topic, messageId);
        const context = await this.connection.archive<TopicContext>(
          this.path('messages/' + segment(messageId) + '/context'),
        );
        const items = (context.items || []).filter((message) => {
          try {
            this.sameScope(topic, message);
            return true;
          } catch {
            return false;
          }
        });
        return {
          items: await this.hydrate(items.slice(0, 41)),
          hasBefore: context.hasBefore,
          hasAfter: context.hasAfter,
        };
      })();
      this.contexts.set(key, cached);
    }
    return cached.catch((error) => {
      if (this.contexts.get(key) === cached) this.contexts.delete(key);
      throw error;
    });
  }
  async message(topic: ArchiveTopicDetail, id: string, contextOf?: string): Promise<ArchiveMessage> {
    if (!contextOf) return this.member(topic, id);
    const context = await this.contextFor(topic, contextOf);
    const message = context.items.find((item) => item.id === id);
    if (!message) throw Error('topic_context_outside_scope');
    return message;
  }
  materialMessage(materialId: string, messageId: string) {
    if (!this.snapshots) throw Error('topic_material_reference_invalid');
    let message: ArchiveMessage;
    try {
      message = this.snapshots.read(materialId);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw Error('topic_material_reference_invalid');
      throw error;
    }
    if (message.id !== messageId) throw Error('topic_material_reference_invalid');
    this.scope(message);
    return message;
  }
  private async scopedGroupMessage(group: WatchedGroup, messageId: string) {
    this.scope(group);
    const message = await this.connection.archive<ArchiveMessage>(this.path('messages/' + segment(messageId)));
    if (message.id !== messageId) throw Error('topic_material_reference_invalid');
    this.sameScope(group, message);
    return message;
  }
  async groupMessage(group: WatchedGroup, messageId: string) {
    return (await this.hydrate([await this.scopedGroupMessage(group, messageId)], true))[0];
  }
  async groupMessages(group: WatchedGroup, query: string, cursor?: string): Promise<GroupChatPage> {
    this.scope(group);
    const params = new URLSearchParams({ sourceId: group.sourceId, channelId: group.channelId, limit: '40', query });
    if (cursor) params.set('cursor', cursor);
    const page = await this.connection.archive<{ items: ArchiveMessage[]; hasMore: boolean; next?: string }>(
      this.path('messages?' + params),
    );
    for (const message of page.items) this.sameScope(group, message);
    return {
      selectionId: 'group-' + createHash('sha256').update(groupKey(group)).digest('hex'),
      items: await this.hydrate(page.items),
      hasMore: page.hasMore,
      ...(page.next ? { next: page.next } : {}),
    };
  }
  async groupContext(group: WatchedGroup, messageId: string): Promise<TopicContext> {
    const anchor = await this.scopedGroupMessage(group, messageId);
    const context = await this.connection.archive<TopicContext>(
      this.path('messages/' + segment(messageId) + '/context'),
    );
    const items = (context.items || []).filter((message) => {
      try {
        this.sameScope(anchor, message);
        return true;
      } catch {
        return false;
      }
    });
    return { ...context, items: await this.hydrate(items.slice(0, 41)) };
  }
  materialOriginal(message: ArchiveMessage, asset: ArchiveAsset) {
    return message.materialId && this.snapshots
      ? this.snapshots.original(message.materialId, asset, () => this.original(asset))
      : this.original(asset);
  }
  async asset(
    topicId: string,
    messageId: string,
    assetId: string,
    contextOf?: string,
    part?: 'original' | 'video-preview' | 'thumbnail',
    materialId?: string,
  ) {
    let message: ArchiveMessage;
    if (materialId) message = this.materialMessage(materialId, messageId);
    else {
      const topic = await this.scopedTopic(topicId);
      const embedded = !contextOf && topic.messages?.find((item) => item.id === messageId);
      message = embedded ? (await this.hydrate([embedded]))[0] : await this.message(topic, messageId, contextOf);
    }
    const asset = message.assets.find((item) => item.id === assetId);
    if (!asset || asset.state !== 'ready') throw Error('topic_asset_not_ready');
    const data =
      part === 'thumbnail'
        ? await this.connection.bytes(
            this.originalPath(asset.id) + '?view=thumbnail',
            'GET',
            undefined,
            MAX_REGISTERED_BYTES,
          )
        : await this.materialOriginal(message, asset);
    if (part === 'thumbnail' && !data.mimeType.startsWith('image/')) throw Error('topic_video_thumbnail_unavailable');
    if (part === 'video-preview') {
      if (!assetIsVideo(asset) || !data.mimeType.startsWith('video/')) throw Error('topic_video_not_video');
      return topicVideoPreview(data.bytes, this.connection.signal);
    }
    if (data.mimeType.startsWith('video/') && data.bytes.length > MAX_INLINE_VIDEO_BYTES)
      throw Error('topic_video_inline_unavailable');
    if (part === 'original' && !assetIsImage(asset) && !assetIsVideo(asset)) return filePreview(data);
    return { mimeType: data.mimeType, base64: data.bytes.toString('base64') };
  }
  private originalPath(id: string) {
    return '/v2/archive/' + this.path('assets/' + segment(id));
  }
  original(asset: ArchiveAsset) {
    return this.connection.bytes(
      this.originalPath(asset.id),
      'GET',
      undefined,
      artifactByteLimit(asset.mimeType || ''),
    );
  }
}
