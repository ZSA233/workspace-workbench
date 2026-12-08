import { mkdirSync, readFileSync, renameSync, writeFileSync } from './io/fs.ts';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { CommunicationsConnection } from './communications-connection.ts';
import { RequirementCopies, requirementHash as hash } from './requirement-copies.ts';
import {
  requirementBindingSchema,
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
const sniffRasterMimeType = (bytes: Buffer) =>
  bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ? 'image/png'
    : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      ? 'image/jpeg'
      : bytes
            .subarray(0, 6)
            .toString()
            .match(/^GIF8[79]a$/)
        ? 'image/gif'
        : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP'
          ? 'image/webp'
          : undefined;
const segment = encodeURIComponent;
type SourceChoice = { revision: number; source?: RequirementSource };
type RawRequirement = {
  id: string;
  recordId: string;
  title?: string;
  description?: unknown;
  descriptionText?: string;
  descriptionState?: string;
  status?: string;
  effectiveStatus?: string;
  priority?: string;
  updatedAt?: number;
  inlineImages?: Array<{
    resourceId: string;
    fieldId: string;
    name: string;
    state: string;
    mimeType?: string;
    offset?: number;
    size?: number;
  }>;
  materials?: RawRequirement['inlineImages'];
};
export class ArchiveRequirements {
  readonly copies: RequirementCopies;
  readonly connection: CommunicationsConnection;
  readonly root: string;
  readonly scope: string;
  constructor(connection: CommunicationsConnection, root: string, scope: string) {
    this.connection = connection;
    this.root = root;
    this.scope = scope;
    this.copies = new RequirementCopies(root, scope);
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
  async sources(): Promise<RequirementSources> {
    const choice = this.choice();
    let response: { items: unknown[] };
    try {
      response = await this.connection.archive(this.path('capability-bindings'));
    } catch (e) {
      if (/archive_route_missing|route_missing|service_http_404/.test(String(e)))
        return { state: 'unavailable', items: [], revision: choice.revision };
      throw e;
    }
    if (!Array.isArray(response.items) || response.items.length > 256) throw Error('requirement_sources_invalid');
    const items: RequirementSource[] = [];
    for (const value of response.items) {
      const result = requirementBindingSchema.safeParse(value);
      if (!result.success || result.data.libraryId !== this.libraryId) continue;
      const b = result.data;
      // Explicit fields only: credentials/unknown binding metadata never reach UI.
      items.push({ ...b, fingerprint: hash(JSON.stringify(b)) });
    }
    const selected = items.find(
      (item) => item.id === choice.source?.id && item.fingerprint === choice.source.fingerprint && item.enabled,
    );
    return { state: selected ? 'ready' : 'unconfigured', items, selected, revision: choice.revision };
  }
  async bind(source: RequirementSource, revision: number) {
    const sources = await this.sources();
    const found = sources.items.find((item) => item.id === source.id && item.fingerprint === source.fingerprint && item.enabled);
    if (!found) throw Error('requirement_source_changed');
    // Describe checks live account authorization and current field IDs. Never
    // infer a hidden legacy description column from its former name.
    const description = await this.connection.archive<{ fields?: Array<{ fieldId?: string; id?: string }> }>(
      this.path(`capability-bindings/${segment(found.id)}/fields`),
    );
    if (
      !Array.isArray(description.fields) ||
      Object.values(found.fieldMap).some((id) => !description.fields!.some((field) => (field.fieldId || field.id) === id))
    )
      throw Error('capability_mapping_unavailable');
    if (this.choice().revision !== revision) throw Error('settings_revision_conflict');
    mkdirSync(join(this.root, 'extensions'), { recursive: true, mode: 0o700 });
    const temporary = this.file() + '.' + randomUUID();
    writeFileSync(temporary, JSON.stringify({ revision: revision + 1, source: found }), { mode: 0o600 });
    renameSync(temporary, this.file());
    return this.sources();
  }
  async source(ref?: Pick<RequirementRef, 'bindingId' | 'fingerprint'>) {
    const selected = (await this.sources()).selected;
    if (!selected || (ref && (ref.bindingId !== selected.id || ref.fingerprint !== selected.fingerprint)))
      throw Error('requirement_source_changed');
    return selected;
  }
  private project(raw: RawRequirement, source: RequirementSource, persist = true) {
    if (!raw.id || (raw.recordId && raw.recordId !== raw.id)) throw Error('requirement_record_invalid');
    // Older helpers may return plain text. Structured descriptions require the
    // service projection; do not stringify a richText object as user content.
    const description = raw.descriptionText ?? (typeof raw.description === 'string' ? raw.description : '');
    const assets = [...(raw.inlineImages || []), ...(raw.materials || [])].map((asset, index) => ({
      ...asset,
      id: hash(JSON.stringify([source.fingerprint, raw.id, asset.fieldId, asset.resourceId, index])),
      mimeType: asset.mimeType || 'application/octet-stream',
    }));
    if (assets.some((asset) => ![source.fieldMap.description, source.fieldMap.attachments].includes(asset.fieldId)))
      throw Error('requirement_record_invalid');
    const value = requirementDetailSchema.parse({
      materialId: hash('validation'),
      id: raw.id,
      source,
      title: raw.title || '',
      description,
      descriptionState: raw.descriptionState || (typeof raw.description === 'string' ? 'ready' : 'unavailable'),
      status: raw.status || '',
      effectiveStatus: raw.effectiveStatus || raw.status || '待处理',
      priority: raw.priority || '',
      updatedAt: raw.updatedAt || 0,
      assets,
    });
    const { materialId, ...body } = value;
    return persist ? this.copies.capture(body) : this.copies.identify(body);
  }
  async list(input: { query: string; status: string; cursor?: string }): Promise<RequirementPage> {
    const source = await this.source();
    const query = new URLSearchParams({ limit: '30', query: input.query, status: input.status });
    if (input.cursor) query.set('cursor', input.cursor);
    const page = await this.connection.archive<{ items: RawRequirement[]; hasMore: boolean; nextCursor?: string }>(
      this.path(`capability-bindings/${segment(source.id)}/requirements?${query}`),
    );
    if (
      !Array.isArray(page.items) ||
      page.items.length > 100 ||
      page.hasMore !== Boolean(page.nextCursor) ||
      (page.nextCursor === input.cursor && page.hasMore)
    )
      throw Error('capability_pagination_invalid');
    return {
      items: page.items.map((item) => this.project(item, source, false)),
      ...(page.hasMore ? { next: page.nextCursor } : {}),
    };
  }
  private async record(ref: RequirementRef) {
    const source = await this.source(ref);
    const raw = await this.connection.archive<RawRequirement>(
      this.path(`capability-bindings/${segment(source.id)}/requirements/${segment(ref.recordId)}`),
    );
    if (raw.id !== ref.recordId) throw Error('requirement_record_invalid');
    return { raw, source };
  }
  async read(ref: RequirementRef) {
    const { raw, source } = await this.record(ref);
    return this.project(raw, source);
  }
  saved(selection: RequirementSelection) {
    if (!selection.body && !selection.assets.length) throw Error('topic_material_empty');
    const record = this.copies.read(selection.materialId),
      ref = requirementRef(record);
    if (
      JSON.stringify(ref) !==
      JSON.stringify({ bindingId: selection.bindingId, fingerprint: selection.fingerprint, recordId: selection.recordId })
    )
      throw Error('requirement_copy_invalid');
    if (
      new Set(selection.assets).size !== selection.assets.length ||
      selection.assets.some((id) => !record.assets.some((asset) => asset.id === id && requirementAssetSelectable(asset)))
    )
      throw Error('requirement_copy_invalid');
    if (selection.body && (!record.description.trim() || record.descriptionState !== 'ready'))
      throw Error('requirement_material_unavailable');
    return record;
  }
  async assertReadable(ref: RequirementRef) {
    await this.record(ref);
  }
  async capture(selection: RequirementSelection) {
    const record = this.saved(selection);
    await this.assertReadable(selection);
    // Sequential bounded reads; selecting an original is the capture boundary.
    for (const asset of record.assets.filter((item) => selection.assets.includes(item.id))) {
      await this.copies.freeze(record.materialId, asset, async () => {
        const data = await this.connection.bytes(
          '/v2/archive/' +
            this.path(
              `capability-bindings/${segment(record.source.id)}/records/${segment(record.id)}/attachments/${segment(asset.resourceId)}?${new URLSearchParams({ fieldId: asset.fieldId })}`,
            ),
          'GET',
          undefined,
          artifactByteLimit(asset.mimeType || 'application/octet-stream'),
        );
        const mimeType = sniffRasterMimeType(data.bytes) || data.mimeType;
        return { bytes: data.bytes, mimeType };
      });
    }
    return record;
  }
  async asset(selection: RequirementSelection, assetId: string) {
    const record = this.saved({ ...selection, assets: [assetId], body: false });
    await this.capture({ ...selection, assets: [assetId], body: false });
    const data = this.copies.original(record.materialId, record.assets.find((item) => item.id === assetId)!);
    return { mimeType: data.mimeType, base64: data.bytes.toString('base64') };
  }
}
