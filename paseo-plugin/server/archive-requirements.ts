import { recentRequirements } from './requirement-recent.ts';
import { requirementContexts } from './requirement-contexts.ts';
import { enrichLabels, requirementAssets, requirementLabels, type RequirementContexts } from './requirement-assets.ts';
import { topicVideoPreview } from './topic-video.ts';
import { MAX_INLINE_VIDEO_BYTES } from '../shared/topic-video.ts';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from './io/fs.ts';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { CommunicationsConnection } from './communications-connection.ts';
import { RequirementCopies, requirementHash as hash } from './requirement-copies.ts';
import {
  requirementBindingSchema,
  inRequirementView,
  type RequirementView,
  requirementDetailSchema,
  requirementAssetSelectable,
  requirementRef,
  type RequirementSource,
  type RequirementSources,
  type RequirementDetail,
  type RequirementPage,
  type RequirementSelection,
  type RequirementRef,
} from '../shared/extensions/project-communications/requirements.ts';
import { artifactByteLimit } from '../shared/artifact-limits.ts';
import { requirementPreview, requirementSignature } from './requirement-preview.ts';
const segment = encodeURIComponent;
// Share only simultaneous reads on the same live connection. In particular
// neither a completed permission check nor an error is cached for later use.
const pendingReads = new WeakMap<CommunicationsConnection, Map<string, Promise<unknown>>>();
async function concurrentRead<T>(connection: CommunicationsConnection, key: string, read: () => Promise<T>) {
  const pending = pendingReads.get(connection) || new Map<string, Promise<unknown>>();
  const current = pending.get(key);
  if (current) return current as Promise<T>;
  pendingReads.set(connection, pending);
  const result = read();
  pending.set(key, result);
  try {
    return await result;
  } finally {
    pending.delete(key);
  }
}

export async function checkRows<T, V>(rows: T[], read: (row: T) => Promise<V>) {
  const results: V[] = [];
  for (let i = 0; i < rows.length; i += 4) results.push(...(await Promise.all(rows.slice(i, i + 4).map(read))));
  return results;
}
type BindingCatalog = { items: unknown[]; accessPolicyVersion?: unknown };
type SourceChoice = {
  revision: number;
  source?: RequirementSource;
  linked?: RequirementSource[];
  previous?: RequirementSource[];
};
type RawRequirement = {
  id: string;
  recordId: string;
  title?: string;
  description?: unknown;
  descriptionText?: string;
  descriptionState?: string;
  status?: string;
  effectiveStatus?: string;
  releasedAt?: number;
  archivedAt?: number;
  priority?: string;
  updatedAt?: number;
  inlineImages?: Array<{
    resourceId: string;
    fieldId: string;
    name?: string;
    filename?: string;
    fileName?: string;
    kind?: string;
    type?: string;
    state: string;
    mimeType?: string;
    sha256?: string;
    offset?: number;
    size?: number;
  }>;
  createdAt?: string;
  notes?: unknown;
  reporter?: string;
  number?: string;
  contentDigest?: string;
  materials?: RawRequirement['inlineImages'];
  attachments?: RawRequirement['inlineImages'];
};
export class ArchiveRequirements {
  readonly copies: RequirementCopies;
  readonly connection: CommunicationsConnection;
  readonly root: string;
  readonly scope: string;
  readonly projectKey: string;
  constructor(connection: CommunicationsConnection, root: string, scope: string, configPath = root) {
    this.projectKey = 'wb-' + hash(configPath);
    this.connection = connection;
    this.root = root;
    this.scope = scope;
    this.copies = new RequirementCopies(root, scope, connection);
  }
  get libraryId() {
    return this.connection.config.libraryId || 'default';
  }
  path(suffix: string) {
    return `libraries/${segment(this.libraryId)}/${suffix}`;
  }
  private file() {
    return join(this.root, 'extensions', 'requirement-source-' + hash(this.scope) + '.json');
  }
  choice(): SourceChoice {
    try {
      return JSON.parse(readFileSync(this.file(), 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { revision: 0 };
      throw e;
    }
  }
  async sources(fresh = false): Promise<RequirementSources> {
    const choice = this.choice();
    let response: BindingCatalog;
    try {
      const path = this.path('capability-bindings');
      const load = () => this.connection.archive<BindingCatalog>(path);
      response = await (fresh ? load() : concurrentRead(this.connection, path, load));
    } catch (e) {
      if (/archive_route_missing|route_missing|service_http_404/.test(String(e)))
        return { state: 'unavailable', items: [], revision: choice.revision };
      throw e;
    }
    if (!Array.isArray(response.items) || response.items.length > 256) throw Error('requirement_sources_invalid');
    const items: RequirementSource[] = [];
    const saved = new Map((choice.linked || []).map((item) => [item.id, item]));
    if (choice.source) saved.set(choice.source.id, choice.source);
    for (const value of response.items) {
      const result = requirementBindingSchema.safeParse(value);
      if (!result.success || result.data.libraryId !== this.libraryId) continue;
      const b = result.data;
      if (b.projectKey && b.projectKey !== this.projectKey) continue;
      // Business identity excludes CS policy. Retain a pre-0.41 fingerprint
      // only when its persisted projection is intact and the business fields
      // still match. This keeps old refs, original IDs and history addressable.
      const { groupGrants: _, ...business } = b;
      let fingerprint = hash(JSON.stringify(business));
      const old = saved.get(b.id);
      if (old && old.fingerprint !== fingerprint) {
        const previous = requirementBindingSchema.safeParse(old);
        if (previous.success && hash(JSON.stringify(previous.data)) === old.fingerprint) {
          const { groupGrants: _oldGrants, ...priorBusiness } = previous.data;
          if (hash(JSON.stringify(priorBusiness)) === fingerprint) fingerprint = old.fingerprint;
        }
      }
      const revision = (value as { accessRevision?: unknown }).accessRevision ?? 0;
      items.push({
        ...b,
        fingerprint,
        ...(response.accessPolicyVersion === 1 &&
        typeof revision === 'number' &&
        Number.isSafeInteger(revision) &&
        revision >= 0
          ? { accessRevision: revision }
          : {}),
      });
    }
    const selected = items.find(
      (item) => item.id === choice.source?.id && item.fingerprint === choice.source.fingerprint && item.enabled,
    );
    const linked = items
      .filter(
        (b) =>
          b.enabled &&
          (b.projectKey === this.projectKey ||
            b.fingerprint === selected?.fingerprint ||
            choice.linked?.some((old) => old.fingerprint === b.fingerprint)),
      )
      .map((b) => b.id);
    return {
      state: selected ? 'ready' : 'unconfigured',
      items,
      selected,
      revision: choice.revision,
      linked,
      ...(response.accessPolicyVersion === 1 ? { accessPolicyVersion: 1 } : {}),
    };
  }
  async bind(source: RequirementSource, revision: number) {
    const sources = await this.sources();
    const found = sources.items.find(
      (item) => item.id === source.id && item.fingerprint === source.fingerprint && item.enabled,
    );
    if (!found) throw Error('requirement_source_changed');
    // Describe checks live account authorization and current field IDs. Never
    // infer a hidden legacy description column from its former name.
    const description = await this.connection.archive<{ fields?: Array<{ fieldId?: string; id?: string }> }>(
      this.path(`capability-bindings/${segment(found.id)}/fields`),
    );
    if (
      !Array.isArray(description.fields) ||
      Object.entries(found.fieldMap).some(
        ([key, id]) => key !== 'context' && !description.fields!.some((field) => (field.fieldId || field.id) === id),
      )
    )
      throw Error('capability_mapping_unavailable');
    this.remember(found, revision);
    return this.sources();
  }
  remember(found: RequirementSource, revision: number) {
    const choice = this.choice();
    if (choice.revision !== revision) throw Error('settings_revision_conflict');
    const before = choice.linked || (choice.source ? [choice.source] : []);
    const previous = [
      ...(choice.previous || []),
      ...before.filter((item) => item.id === found.id && item.fingerprint !== found.fingerprint),
    ];
    // Re-selecting an old table must keep the exact projection that originally
    // produced its fingerprint. Only sources() supplies current permissions.
    const snapshot = before.find((item) => item.id === found.id && item.fingerprint === found.fingerprint) ?? found;
    const linked = [...before.filter((item) => item.id !== found.id), snapshot];
    mkdirSync(join(this.root, 'extensions'), { recursive: true, mode: 0o700 });
    const temporary = this.file() + '.' + randomUUID();
    writeFileSync(
      temporary,
      JSON.stringify({ ...choice, revision: revision + 1, source: snapshot, linked, previous }),
      {
        mode: 0o600,
      },
    );
    renameSync(temporary, this.file());
  }
  aliases(source: RequirementSource) {
    return (this.choice().previous || []).filter(
      (old) =>
        old.id === source.id &&
        old.sourceId === source.sourceId &&
        old.sourceAccountId === source.sourceAccountId &&
        old.tableId === source.tableId &&
        old.targetId === source.targetId,
    );
  }
  async source(ref?: Pick<RequirementRef, 'bindingId' | 'fingerprint'>, catalog?: RequirementSources) {
    const all = catalog ?? (await this.sources());
    const selected = ref ? all.items.find((b) => b.id === ref.bindingId && all.linked?.includes(b.id)) : all.selected;
    if (!selected || (ref && (ref.bindingId !== selected.id || ref.fingerprint !== selected.fingerprint)))
      throw Error('requirement_source_changed');
    return selected;
  }
  private project(
    raw: RawRequirement,
    live: RequirementSource,
    persist = true,
    context?: RequirementContexts,
    recoverId?: string,
  ) {
    // Never freeze today's authorization in a new material snapshot.
    const { groupGrants: _, accessRevision: _revision, ...source } = live;
    if (!raw.id && raw.recordId) raw = { ...raw, id: raw.recordId };
    if (!raw.id || (raw.recordId && raw.recordId !== raw.id)) throw Error('requirement_record_invalid');
    // Older helpers may return plain text. Structured descriptions require the
    // service projection; do not stringify a richText object as user content.
    const description = raw.descriptionText ?? (typeof raw.description === 'string' ? raw.description : '');
    // Notes can be plain text or the table's rich-text cell. Keep the raw
    // Markdown unchanged for copy/edit, including its newlines and links.
    const cell = raw.notes;
    const notes = typeof cell === 'string' ? cell
      : cell && typeof cell === 'object' && 'markdown' in cell && typeof cell.markdown === 'string'
        ? cell.markdown : undefined;
    const notesReadOnly = cell != null && (notes === undefined ||
      (typeof cell === 'object' && Object.keys(cell).some((key) => key !== 'markdown')));
    const rawFiles = Array.isArray(raw.attachments) ? raw.attachments : [];
    const hints = new Map(rawFiles.filter((a) => a?.resourceId).map((a) => [a.resourceId, a]));
    const table = [...(raw.inlineImages || []), ...(raw.materials || rawFiles)].map((asset, index) => {
      const hint = asset.fieldId === source.fieldMap.attachments ? hints.get(asset.resourceId) : undefined;
      const labels = requirementLabels(asset);
      return {
        resourceId: asset.resourceId,
        fieldId: asset.fieldId,
        ...(hint && (!hint.sha256 || !asset.sha256 || hint.sha256 === asset.sha256)
          ? enrichLabels(labels, requirementLabels(hint))
          : labels),
        state: asset.state,
        size: asset.size,
        offset: asset.offset,
        sha256: asset.sha256 || undefined,
        id: hash(JSON.stringify([source.fingerprint, raw.id, asset.fieldId, asset.resourceId, index])),
      };
    });
    if (table.some((asset) => ![source.fieldMap.description, source.fieldMap.attachments].includes(asset.fieldId)))
      throw Error('requirement_record_invalid');
    // Intentionally omit the legacy context column (an internal CS locator).
    // Resolve captured messages by binding + row, leaving user links untouched.
    const value = requirementDetailSchema.parse({
      materialId: hash('validation'),
      id: raw.id,
      source,
      title: raw.title || '',
      description,
      descriptionState: raw.descriptionState || (typeof raw.description === 'string' ? 'ready' : 'unavailable'),
      status: raw.status || '',
      effectiveStatus: raw.effectiveStatus || raw.status || '待处理',
      ...(raw.releasedAt ? { releasedAt: raw.releasedAt } : {}),
      ...(raw.archivedAt ? { archivedAt: raw.archivedAt } : {}),
      priority: raw.priority || '',
      updatedAt: raw.updatedAt || 0,
      ...(typeof raw.createdAt === 'string' ? { createdAt: raw.createdAt } : {}),
      ...(raw.contentDigest ? { contentDigest: raw.contentDigest } : {}),
      ...(notes !== undefined ? { notes } : {}),
      ...(notesReadOnly ? { notesReadOnly: true } : {}),
      ...(typeof raw.reporter === 'string' ? { reporter: raw.reporter } : {}),
      ...(raw.number ? { number: String(raw.number) } : {}),
      ...requirementAssets(table, context),
    });
    const { materialId, ...body } = value;
    if (recoverId && this.copies.identify(body).materialId !== recoverId) {
      // Old list offers hashed the entire source, including its group grants.
      // Reconstruct only the exact old snapshot, never permissions from it.
      const choice = this.choice();
      const saved = [choice.source, ...(choice.linked || [])].find(
        (s) => s?.id === source.id && s.fingerprint === source.fingerprint,
      );
      if (saved?.groupGrants) {
        const legacy = {
          ...body,
          source: requirementDetailSchema.shape.source.parse({ ...source, groupGrants: saved.groupGrants }),
        };
        if (this.copies.identify(legacy).materialId === recoverId) return this.copies.capture(legacy);
      }
      throw Error('requirement_snapshot_expired');
    }
    return persist ? this.copies.capture(body) : this.copies.offer(body);
  }
  async sourceOptions(): Promise<RequirementSources> {
    const catalog = await this.sources();
    if (catalog.selected) catalog.recent = recentRequirements(this.root, this.scope, catalog.selected).read();
    return catalog;
  }
  async list(input: {
    view?: RequirementView;
    query: string;
    status: string;
    cursor?: string;
    source?: Pick<RequirementRef, 'bindingId' | 'fingerprint'>;
  }): Promise<RequirementPage> {
    const source = await this.source(input.source);
    const query = new URLSearchParams({ limit: '30', query: input.query, status: input.status });
    if (input.cursor) query.set('cursor', input.cursor);
    const page = await this.connection.archive<{ items: RawRequirement[]; hasMore: boolean; nextCursor?: string }>(
      this.path(`capability-bindings/${segment(source.id)}/requirements?${query}`),
      'GET', undefined, { timeoutMs: 90_000 },
    );
    if (
      !Array.isArray(page.items) ||
      page.items.length > 100 ||
      page.hasMore !== Boolean(page.nextCursor) ||
      (page.nextCursor === input.cursor && page.hasMore)
    )
      throw Error('capability_pagination_invalid');
    const now = Date.now();
    const view = input.view ?? '当前需求';
    const items = page.items.map((item) => this.project(item, source, false))
      .filter((item) => inRequirementView(item, view, now));
    if (view === '当前需求' && !input.query && !input.status && !input.cursor)
      recentRequirements(this.root, this.scope, source).save(items);
    return {
      items,
      ...(page.hasMore ? { next: page.nextCursor } : {}),
    };
  }
  private async record(ref: RequirementRef, catalog?: RequirementSources) {
    const source = await this.source(ref, catalog);
    const raw = await this.connection.archive<RawRequirement>(
      this.path(`capability-bindings/${segment(source.id)}/requirements/${segment(ref.recordId)}`),
    );
    if ((raw.id || raw.recordId) !== ref.recordId) throw Error('requirement_record_invalid');
    return { raw, source };
  }
  private async contexts(ref: RequirementRef, source: RequirementSource) {
    const path = this.path(
      'capability-bindings/' + segment(ref.bindingId) + '/records/' + segment(ref.recordId) + '/contexts',
    );
    return requirementContexts(
      (cursor) => this.connection.archive(path + (cursor ? '?' + new URLSearchParams({ cursor }) : '')),
      source,
    );
  }
  async withContexts(ref: RequirementRef, tableMaterialId: string) {
    const source = await this.source(ref);
    let table: RequirementDetail;
    try {
      table = this.copies.read(tableMaterialId);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const live = await this.record(ref);
      table = this.project(live.raw, live.source, true, undefined, tableMaterialId);
    }
    if (
      table.id !== ref.recordId ||
      table.source.fingerprint !== source.fingerprint ||
      table.source.id !== source.id ||
      table.materialId !== tableMaterialId ||
      table.tableMaterialId
    )
      throw Error('requirement_snapshot_expired');
    // The CS contexts endpoint validates live row access. Link those originals
    // to the exact list version the user opened, not a newer table projection.
    const context = await this.contexts(ref, source).catch((error) => {
      if (/route_missing|service_http_404/.test(String(error))) return { messages: [], assets: [] };
      throw error;
    });
    const { materialId, ...body } = requirementDetailSchema.parse({
      ...table,
      tableMaterialId,
      ...requirementAssets(table.assets, context),
    });
    return this.copies.capture(body);
  }
  async read(ref: RequirementRef, includeContexts = false, catalog?: RequirementSources) {
    const { raw, source } = await this.record(ref, catalog);
    if (!includeContexts) return this.project(raw, source);
    try {
      return this.project(raw, source, true, await this.contexts(ref, source));
    } catch (error) {
      const { materialId: _, ...body } = this.project(raw, source, false);
      if (/route_missing|service_http_404/.test(String(error))) return this.copies.capture(body);
      return this.copies.capture({ ...body, contextError: true });
    }
  }
  saved(selection: RequirementSelection) {
    if (!selection.body && !selection.assets.length && !selection.messages?.length) throw Error('topic_material_empty');
    const record = this.copies.read(selection.materialId),
      ref = requirementRef(record);
    if (
      JSON.stringify(ref) !==
      JSON.stringify({
        bindingId: selection.bindingId,
        fingerprint: selection.fingerprint,
        recordId: selection.recordId,
      })
    )
      throw Error('requirement_copy_invalid');
    if (
      new Set(selection.assets).size !== selection.assets.length ||
      selection.assets.some(
        (id) => !record.assets.some((asset) => asset.id === id && requirementAssetSelectable(asset)),
      )
    )
      throw Error('requirement_copy_invalid');
    const keys = selection.messages || [];
    if (
      new Set(keys).size !== keys.length ||
      keys.some((k) => !record.messages?.some((m) => m.key === k)) ||
      Object.keys(selection.messageEdits || {}).some((k) => !keys.includes(k)) ||
      (!selection.body && selection.editedText !== undefined)
    )
      throw Error('requirement_copy_invalid');
    if (selection.body && (!record.description.trim() || record.descriptionState !== 'ready'))
      throw Error('requirement_material_unavailable');
    return record;
  }
  async assertReadable(ref: RequirementRef, catalog?: RequirementSources, mediaKey?: string) {
    const { raw, source } = mediaKey
      ? await concurrentRead(this.connection, mediaKey, () => this.record(ref))
      : await this.record(ref, catalog);
    if ('materialId' in ref) {
      const selection = ref as RequirementSelection;
      let saved: RequirementDetail;
      try {
        saved = this.saved(selection);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        // A list projection may have been evicted or the host restarted.
        // Reconstruct it only if it is byte-for-byte the selected version.
        this.project(raw, source, true, undefined, selection.materialId);
        saved = this.saved(selection);
      }
      const assets = saved.assets.filter((a) => a.contextId && selection.assets.includes(a.id));
      if (selection.messages?.length || assets.length) {
        const live = mediaKey
          ? await concurrentRead(this.connection, mediaKey + ':contexts', () => this.contexts(ref, source))
          : await this.contexts(ref, source);
        if (
          selection.messages?.some((k) => !live.messages.some((m) => m.key === k)) ||
          assets.some((a) => !live.assets.some((b) => a.id === b.id))
        )
          throw Error('requirement_context_denied');
      }
    }
    return source;
  }
  async assertMany(refs: RequirementRef[]) {
    if (!refs.length) return;
    const sources = await this.sources();
    await checkRows(refs, (ref) => this.assertReadable(ref, sources));
  }
  async capture(selection: RequirementSelection, catalog?: RequirementSources, mediaKey?: string) {
    await this.assertReadable(selection, catalog, mediaKey);
    const record = this.saved(selection);
    // Freeze only selected originals, never unselected files in a list page.
    for (const asset of record.assets.filter((item) => selection.assets.includes(item.id))) {
      await this.copies.freeze(record.materialId, asset, async () => {
        const data = await this.connection.bytes(
          '/v2/archive/' +
            this.path(
              asset.contextId
                ? `capability-bindings/${segment(record.source.id)}/records/${segment(record.id)}/contexts/${segment(asset.contextId)}/assets/${segment(asset.resourceId)}`
                : `capability-bindings/${segment(record.source.id)}/records/${segment(record.id)}/attachments/${segment(asset.resourceId)}?${new URLSearchParams({ fieldId: asset.fieldId })}`,
            ),
          'GET',
          undefined,
          artifactByteLimit(asset.mimeType || 'application/octet-stream'),
          { archiveBinary: true },
        );
        const mimeType = requirementSignature(data.bytes) || data.mimeType;
        return { bytes: data.bytes, mimeType };
      });
    }
    return record;
  }
  async historyContexts(ref: RequirementRef, source: RequirementSource, records: RequirementDetail[]) {
    if (!records.some((r) => r.messages?.length || r.assets.some((a) => a.contextId))) return;
    const live = await this.contexts(ref, source).catch(() => undefined);
    for (const row of records) {
      row.messages = row.messages?.filter((m) => live?.messages.some((x) => x.key === m.key));
      row.assets = row.assets.filter(
        (a) =>
          !a.contextId ||
          live?.assets.some(
            (x) => x.contextId === a.contextId && x.messageKey === a.messageKey && x.resourceId === a.resourceId,
          ),
      );
    }
  }
  async asset(selection: RequirementSelection, assetId: string, part: 'original' | 'video-preview' = 'original') {
    const single = { ...selection, assets: [assetId], body: false };
    let record: RequirementDetail;
    // Reconfigured bindings may display previously frozen bytes, never fetch
    // new bytes under a retired mapping or use it to authorize another send.
    const current = this.choice().linked?.find((item) => item.id === selection.bindingId);
    if (
      current &&
      current.fingerprint !== selection.fingerprint &&
      this.aliases(current).some((old) => old.fingerprint === selection.fingerprint)
    ) {
      record = this.saved(single);
      const ref = { bindingId: current.id, fingerprint: current.fingerprint, recordId: record.id };
      await this.assertReadable(ref);
      await this.historyContexts(ref, current, [record]);
      if (!record.assets.some((a) => a.id === assetId)) throw Error('requirement_context_denied');
    } else {
      const key = JSON.stringify([
        this.scope,
        selection.bindingId,
        selection.fingerprint,
        selection.recordId,
        selection.materialId,
      ]);
      // Images mounted together on the same detail share one row check.
      record = await concurrentRead(this.connection, key + ':' + assetId, () => this.capture(single, undefined, key));
    }
    const asset = record.assets.find((item) => item.id === assetId)!;
    const data = this.copies.original(record.materialId, asset);
    if (part === 'video-preview') return topicVideoPreview(data.bytes, this.connection.signal);
    if (data.mimeType.startsWith('video/') && data.bytes.length > MAX_INLINE_VIDEO_BYTES)
      throw Error('topic_video_inline_unavailable');
    return requirementPreview(data);
  }
}
