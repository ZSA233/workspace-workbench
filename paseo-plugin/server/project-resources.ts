import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from './io/fs.ts';
import { digest } from './session-state.ts';
import { requirementHash as hash } from './requirement-copies.ts';
import { checkRows, type ArchiveRequirements } from './archive-requirements.ts';
import { ArchiveServiceError } from './communications-connection.ts';
import { rejectedStatusWrite } from './requirement-updates.ts';
import {
  requirementBindingSchema,
  type RequirementRef,
  type RequirementSource,
} from '../shared/extensions/project-communications/requirements.ts';
import { tapdSourceUrl } from '../shared/extensions/project-communications/issues.ts';
import {
  commonNoticeGroups,
  tableAccessSummary,
  resourcePublication,
  noticeOptionsSchema,
  noticeSchema,
  templateFields,
  resourceFieldMap,
  editableFieldMap,
  type ProjectAction,
  type ResourceAccount,
  type ResourceColumn,
  type ResourceReceipt,
  type Transition,
} from '../shared/extensions/project-communications/project-resources.ts';

const segment = encodeURIComponent;
const key = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const id = z
  .string()
  .min(1)
  .max(512)
  .refine((id) => id !== '.' && id !== '..' && !/[\u0000-\u001f]/.test(id));
const accountSchema = z.object({
  id,
  name: z.string().optional(),
  provider: z.string(),
  enabled: z.boolean(),
  status: z.object({ authenticated: z.boolean(), identity: z.object({ profile: id }) }),
});
const options = z.array(z.union([id, z.object({ name: id }).transform((row) => row.name)])).max(256);
const columns = z
  .array(
    z.object({ id: key.optional(), fieldId: key.optional(), name: id, type: z.string(), options: options.nullish() }),
  )
  .max(512)
  .transform((list) =>
    list.map(
      (field) =>
        ({
          id: key.parse(field.fieldId || field.id),
          name: field.name,
          type: field.type,
          options: field.options || [],
        }) satisfies ResourceColumn,
    ),
  );
const issueTransitions = z.object({
  writable: z.boolean().default(false),
  status: z.string().nullish(),
  version: id.or(z.literal('')).nullish(),
  sourceUrl: z.string().optional().catch(undefined),
  reason: z.string().optional().catch(undefined),
  items: z.array(z.object({ id, name: id, requiredFields: z.array(id).nullish() })).nullish(),
});
const tableRead = z.object({
  nodeId: key,
  readable: z.boolean(),
  sourceId: id.optional(),
  sourceAccountId: id.optional(),
  tables: z.unknown().optional(),
  fields: z.unknown().optional(),
});
const savedRecord = z.object({
  id,
  bindingId: id.optional(),
  libraryId: id.optional(),
  state: z.string(),
  recordId: z.string().nullish(),
  result: z.object({ recordId: z.string().optional() }).nullish().catch(undefined),
  error: z.string().nullish().catch(undefined),
  submissionState: z.literal('not_submitted').optional().catch(undefined),
});
const operation = z.object({
  requestId: id,
  submissionState: z.literal('not_submitted').optional().catch(undefined),
  state: z.enum(['dispatching', 'uncertain', 'failed', 'verified']),
  status: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  error: z.string().optional().catch(undefined),
  deliveryState: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
});
type Write = Exclude<Extract<ProjectAction, { requestId: string }>, { action: 'resources.receipt' }>;
type Journal = { input: Write; intent: string; result: ResourceReceipt; lookup: string };
const live = new Set<string>();
const pending = (r: ResourceReceipt) => r.state === 'dispatching' || r.state === 'uncertain';

export class ProjectResources {
  readonly archive: ArchiveRequirements;
  readonly current: () => void;
  readonly root: string;
  constructor(archive: ArchiveRequirements, current: () => void) {
    this.archive = archive;
    this.current = current;
    this.root = join(
      archive.root,
      'extensions',
      'resource-operations',
      digest([archive.projectKey, archive.connection.config.endpoint, archive.libraryId]),
    );
  }
  private async request<T = unknown>(path: string, method = 'GET', body?: unknown, timeoutMs?: number) {
    this.current();
    const value = await this.archive.connection.archive<T>(this.archive.path(path), method, body, { timeoutMs });
    this.current();
    return value;
  }
  private path(requestId: string) {
    return join(this.root, hash(requestId) + '.json');
  }
  private read(requestId: string): Journal | undefined {
    const file = this.path(requestId);
    if (!existsSync(file)) return;
    const entry = JSON.parse(readFileSync(file, 'utf8')) as Journal;
    if (entry.result.requestId !== requestId || entry.input.requestId !== requestId)
      throw Error('request_identity_conflict');
    return entry;
  }
  private persist(path: string, value: unknown, first = false) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (first) {
      writeFileSync(path, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
      return;
    }
    const temp = path + '.' + randomUUID();
    writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
  }
  private pending(): Journal[] {
    if (!existsSync(this.root)) return [];
    return readdirSync(this.root)
      .filter((file) => /^[a-f0-9]{64}\.json$/.test(file))
      .map((file) => JSON.parse(readFileSync(join(this.root, file), 'utf8')) as Journal)
      .filter((row) => pending(row.result));
  }
  private async accounts(): Promise<ResourceAccount[]> {
    const { items } = await this.request<{ items: unknown[] }>('sources');
    return items.flatMap((raw) => {
      const r = accountSchema.safeParse(raw);
      if (!r.success || !r.data.enabled || r.data.provider !== 'dingtalk' || !r.data.status.authenticated) return [];
      const row = r.data;
      return [{ sourceId: row.id, sourceAccountId: row.status.identity.profile, name: row.name || row.id }];
    });
  }
  private async account(input: Pick<ResourceAccount, 'sourceId' | 'sourceAccountId'>) {
    if (
      !(await this.accounts()).some(
        (item) => item.sourceId === input.sourceId && item.sourceAccountId === input.sourceAccountId,
      )
    )
      throw Error('capability_account_revoked');
  }
  private async discover(input: Extract<ProjectAction, { action: 'requirements.discover' }>) {
    let url: URL;
    try {
      url = new URL(input.url);
    } catch {
      throw Error('requirement_link_invalid');
    }
    if (
      url.origin !== 'https://alidocs.dingtalk.com' ||
      url.username ||
      url.password ||
      !/^\/i\/nodes\/[\w-]+\/?$/.test(url.pathname)
    )
      throw Error('requirement_link_invalid');
    await this.account(input);
    const data = tableRead.parse(
      await this.request('sources/' + segment(input.sourceId) + '/dingtalk/read', 'POST', {
        url: url.href,
        sourceAccountId: input.sourceAccountId,
        operation: input.tableId ? 'tables.describe' : 'tables.list',
        input: input.tableId ? { tableId: input.tableId } : {},
      }),
    );
    if (
      !data.readable ||
      (data.sourceAccountId && data.sourceAccountId !== input.sourceAccountId) ||
      (data.sourceId && data.sourceId !== input.sourceId)
    )
      throw Error('requirement_table_unavailable');
    const targetId = data.nodeId;
    return {
      targetId,
      url: 'https://alidocs.dingtalk.com/i/nodes/' + targetId,
      tables: input.tableId
        ? []
        : z
            .array(z.object({ id: key.optional(), tableId: key.optional(), name: id }))
            .parse(data.tables)
            .map((table) => ({ id: key.parse(table.tableId || table.id), name: table.name })),
      fields: input.tableId ? columns.parse(data.fields) : [],
    };
  }
  private transitionPath(issueId: string) {
    return 'sources/' + segment('tapd:issues') + '/issues/' + segment(issueId) + '/transitions';
  }
  private async transitions(issueId: string): Promise<Transition> {
    const response = await this.request(this.transitionPath(issueId), 'GET', undefined, 55_000).catch((error) => {
      if (error instanceof Error && error.name === 'AbortError') throw Error('issue_transition_timeout');
      throw error;
    });
    const value = issueTransitions.parse(response);
    if (value.writable && (!value.version || !value.status)) throw Error('issue_transition_incomplete');
    return {
      ...value,
      status: value.status || '',
      version: value.version || '',
      sourceUrl: tapdSourceUrl(value.sourceUrl),
      items: (value.items || []).map((item) => ({ ...item, requiredFields: item.requiredFields || [] })),
    };
  }
  private async supportedCatalog() {
    // An older CS treats an empty group list as a revocation. Check this
    // connection again at the write boundary, even if the UI saw support.
    const catalog = await this.archive.sources(true);
    this.current();
    if (catalog.accessPolicyVersion !== 1) throw Error('project_access_upgrade_required');
    return catalog;
  }
  private async summary(source: RequirementSource) {
    const raw = await this.request('project-resources/' + segment(source.id) + '/access-summary');
    const parsed = tableAccessSummary.safeParse(raw);
    if (
      !parsed.success ||
      parsed.data.bindingId !== source.id ||
      parsed.data.bindingRevision !== source.revision ||
      parsed.data.accessRevision !== source.accessRevision ||
      parsed.data.enabled !== source.enabled
    )
      throw Error('project_access_changed');
    return parsed.data;
  }
  private async noticeTargets(refs: RequirementRef[]) {
    const catalog = await this.archive.sources(true);
    const sources = await Promise.all(refs.map((ref) => this.archive.source(ref, catalog)));
    const byId = new Map(sources.map((item) => [item.id, item]));
    const active = await checkRows([...byId.values()], async (source) => {
      let groupGrants = source.groupGrants || [];
      if (catalog.accessPolicyVersion === 1) {
        const { groups } = await this.summary(source);
        groupGrants = groupGrants.filter((g) =>
          groups.some(
            (a) =>
              a.channelId === g.channelId &&
              a.active &&
              a.operations.includes('read') &&
              a.operations.includes('notify'),
          ),
        );
      }
      return { ...source, groupGrants };
    });
    return { groups: commonNoticeGroups(active), sources };
  }
  private async noticeRecords(refs: RequirementRef[], channel: string) {
    const { groups, sources } = await this.noticeTargets(refs);
    if (!groups.includes(channel)) throw Error('requirement_notification_denied');
    return refs.map((ref, i) => ({
      bindingId: ref.bindingId,
      recordId: ref.recordId,
      bindingRevision: sources[i].revision,
    }));
  }
  private async preview(input: Extract<ProjectAction, { action: 'requirements.previewNotice' }>) {
    const records = await this.noticeRecords(input.records, input.channelId);
    if (new Set(records.map((row) => digest(row))).size !== records.length)
      throw Error('duplicate_requirement_selection');
    const preview = noticeSchema.parse(
      await this.request(
        'project-resources/notifications/preview',
        'POST',
        {
          channelId: input.channelId,
          records,
          ...(input.card ? { card: input.card } : {}),
          text: input.text,
        },
        90_000,
      ),
    );
    if (
      !!input.card !== !!preview.card ||
      (input.card && Boolean(input.card.cardOnly) !== (preview.card?.short === '')) ||
      (input.card?.cardOnly && (preview.card?.labels.length || preview.card?.quote || input.card.mentionIds.length)) ||
      (input.card && (preview.card?.quote?.id !== input.card.quoteId || preview.card?.link !== input.card.link))
    )
      throw Error('requirement_preview_changed');
    if (preview.channelId !== input.channelId || preview.expiresAt <= Date.now())
      throw Error('requirement_preview_changed');
    this.persist(join(this.root, 'previews', digest(preview.previewId)), {
      digest: digest(preview),
      records: input.records,
    });
    return preview;
  }
  private async prepare(input: Write) {
    const { requestId } = input;
    const path = 'project-resources/';
    const lookup = path + 'operations/' + requestId;
    switch (input.action) {
      case 'requirements.provision': {
        await this.account(input);
        await this.supportedCatalog();
        const { action, ...body } = input;
        return {
          path: path + 'provision',
          body: { ...body, fields: templateFields },
          label: '新建表 · ' + input.tableName,
          lookup,
        };
      }
      case 'requirements.publish': {
        const item = resourcePublication.parse(input.resource);
        await this.account(item);
        const existing = (await this.supportedCatalog()).items.find((other) => other.id === item.id);
        if (
          (existing?.revision || 0) !== item.revision ||
          (existing &&
            (existing.projectKey !== this.archive.projectKey ||
              existing.targetId !== item.targetId ||
              existing.tableId !== item.tableId ||
              existing.sourceId !== item.sourceId ||
              existing.sourceAccountId !== item.sourceAccountId))
        )
          throw Error('requirement_source_changed');
        // Only the exact existing binding can carry a historical context ID.
        // Never accept a new or replacement ID from a client or a template.
        const fieldMap = {
          ...editableFieldMap.parse(item.fieldMap),
          ...(existing?.fieldMap.context ? { context: existing.fieldMap.context } : {}),
        };
        const mapped = Object.values(fieldMap).filter(Boolean);
        if (mapped.length !== new Set(mapped).size || new Set(item.statuses).size !== item.statuses.length)
          throw Error('capability_mapping_unavailable');
        return {
          path: 'project-resources',
          body: {
            ...item,
            fieldMap,
            preserveAccess: true,
            groupGrants: [],
            projectKey: this.archive.projectKey,
            requestId,
          },
          label: '保存配置 · ' + item.name,
          lookup: path + 'publications/' + requestId,
        };
      }
      case 'requirements.save': {
        const source = await this.archive.source(input);
        if (input.fields.status && !source.statuses.includes(input.fields.status))
          throw Error('invalid_capability_status');
        if (input.recordId) {
          const original = await this.archive.read({ ...input, recordId: input.recordId });
          if (original.contentDigest !== input.expectedDigest) throw Error('requirement_edit_conflict');
          if (original.notesReadOnly && input.fields.notes !== undefined) throw Error('requirement_notes_readonly');
        }
        const fields = Object.fromEntries(
          Object.entries(input.fields).filter(([k]) => Boolean(source.fieldMap[k as keyof typeof source.fieldMap])),
        );
        if (!input.fields.description.trim()) throw Error('requirement_description_required');
        return {
          path:
            'capability-bindings/' +
            segment(source.id) +
            '/requirements' +
            (input.recordId ? '/' + segment(input.recordId) : ''),
          method: input.recordId ? 'PUT' : 'POST',
          body: { ...fields, requestId, bindingRevision: source.revision, expectedDigest: input.expectedDigest },
          label: (input.recordId ? '编辑需求 · ' : '新增需求 · ') + source.name,
          lookup: 'capability-operations/' + hash(JSON.stringify([source.id, requestId])),
        };
      }
      case 'issues.transition': {
        const before = await this.transitions(input.issueId);
        const option = before.items.find((option) => option.id === input.status);
        if (!before.writable || !option || input.version !== before.version) throw Error('issue_transition_changed');
        const fields = Object.fromEntries((option.requiredFields || []).map((k) => [k, input.fields?.[k]?.trim()]));
        if (Object.values(fields).some((value) => !value)) throw Error('issue_transition_fields_required');
        return {
          path: this.transitionPath(input.issueId),
          body: { version: input.version, requestId, status: option.id, fields },
          label: 'TAPD · ' + option.name,
          lookup,
        };
      }
      case 'requirements.notify': {
        const { preview } = input;
        const saved = JSON.parse(readFileSync(join(this.root, 'previews', digest(preview.previewId)), 'utf8'));
        if (digest(preview) !== saved.digest || preview.expiresAt <= Date.now())
          throw Error('requirement_preview_changed');
        const records = await this.noticeRecords(saved.records, preview.channelId).catch((error) => {
          if (
            error instanceof Error &&
            ['requirement_notification_denied', 'requirement_source_changed'].includes(error.message)
          )
            throw error;
          // This is still before the journal claim and the notification POST.
          throw Error('requirement_notice_check_failed');
        });
        return {
          path: path + 'notifications',
          body: { previewId: preview.previewId, sha256: preview.sha256, requestId },
          label: '发送到钉钉 · ' + preview.channelId,
          lookup,
          intent: digest([input.action, preview.channelId, records.map((r) => [r.bindingId, r.recordId]).sort()]),
        };
      }
    }
  }
  private async settle(row: Journal, value: unknown) {
    const { input, result } = row;
    if (input.action === 'requirements.publish') {
      const binding = requirementBindingSchema.parse(value);
      if (
        binding.id !== input.resource.id ||
        binding.projectKey !== this.archive.projectKey ||
        binding.libraryId !== this.archive.libraryId ||
        binding.sourceAccountId !== input.resource.sourceAccountId ||
        binding.sourceId !== input.resource.sourceId ||
        binding.targetId !== input.resource.targetId ||
        binding.tableId !== input.resource.tableId ||
        binding.revision <= input.resource.revision
      )
        throw Error('requirement_source_changed');
      const live = (await this.archive.sources()).items.find((b) => b.id === binding.id);
      if (!live || live.revision !== binding.revision) throw Error('requirement_source_changed');
      this.current();
      this.archive.remember(live, this.archive.choice().revision);
      result.bindingId = binding.id;
      result.fingerprint = live.fingerprint;
      result.state = 'verified';
    } else if (input.action === 'requirements.save') {
      const raw = savedRecord.parse(value);
      if (
        raw.id !== row.lookup.split('/').at(-1) ||
        (raw.bindingId && raw.bindingId !== input.bindingId) ||
        (raw.libraryId && raw.libraryId !== this.archive.libraryId)
      )
        throw Error('requirement_operation_invalid');
      result.operationId = raw.id;
      if (raw.state === 'verified') {
        const recordId = key.parse(raw.recordId || raw.result?.recordId || input.recordId);
        if (input.recordId && recordId !== input.recordId) throw Error('requirement_operation_invalid');
        const live = await this.archive.read({ ...input, recordId });
        result.recordId = live.id;
        result.status = live.effectiveStatus;
        result.bindingId = input.bindingId;
        result.state = 'verified';
        if (input.fields.status && live.status !== input.fields.status) {
          result.state = 'failed';
          result.error = 'requirement_status_changed';
        }
      } else if (raw.state === 'failed') {
        result.state = 'failed';
        result.error = String(raw.error || '写入失败');
        if (raw.submissionState) result.submissionState = raw.submissionState;
      } else result.state = raw.state === 'dispatching' ? 'dispatching' : 'uncertain';
    } else {
      const data = operation.parse(value);
      if (data.requestId !== input.requestId) throw Error('request_identity_conflict');
      if (data.state === 'verified' && input.action === 'requirements.provision') {
        const raw = z
          .object({ targetId: key, tableId: key, fields: columns, fieldMap: resourceFieldMap.partial() })
          .parse(value);
        const targetId = raw.targetId;
        Object.assign(result, {
          targetId,
          tableId: raw.tableId,
          url: 'https://alidocs.dingtalk.com/i/nodes/' + targetId,
          fields: raw.fields,
          fieldMap: raw.fieldMap,
        });
      }
      if (input.action === 'issues.transition') {
        const scope = z
          .object({
            issueId: id.nullish(),
            requestedStatus: id.nullish(),
            sourceId: id.nullish(),
            libraryId: id.nullish(),
          })
          .parse(value);
        if (
          (scope.issueId && scope.issueId !== input.issueId) ||
          (scope.libraryId && scope.libraryId !== this.archive.libraryId) ||
          (scope.sourceId && scope.sourceId !== 'tapd:issues') ||
          (scope.requestedStatus && scope.requestedStatus !== input.status)
        )
          throw Error('request_identity_conflict');
        if (data.state === 'verified') {
          const live = await this.transitions(input.issueId);
          if (input.status !== data.status || live.status !== data.status) throw Error('issue_transition_readback');
        }
      }
      if (input.action === 'requirements.notify') {
        result.channelId = input.preview.channelId;
        if (data.state === 'verified' && !['accepted', 'delivered'].includes(data.deliveryState || ''))
          throw Error('requirement_notification_unconfirmed');
      }
      Object.assign(result, data);
    }
  }
  private async execute(row: Journal, send?: () => Promise<unknown>) {
    const file = this.path(row.result.requestId);
    if (live.has(file) || !pending(row.result)) return row.result;
    live.add(file);
    let received = false;
    try {
      try {
        const value = await (send ? send() : this.request(row.lookup, 'GET', undefined, 55_000));
        received = true;
        delete row.result.error;
        await this.settle(row, value);
      } catch (error) {
        const rejected =
          send &&
          !received &&
          (row.input.action === 'issues.transition' || row.input.action === 'requirements.save'
            ? rejectedStatusWrite(error, row.input.action === 'issues.transition')
            : error instanceof ArchiveServiceError &&
              ([400, 401, 403, 404, 422].includes(error.code) ||
                (row.input.action === 'requirements.publish' &&
                  error.code === 409 &&
                  error.message === 'project_access_conflict')));
        row.result.state = rejected ? 'failed' : 'uncertain';
        if (rejected) row.result.submissionState = 'not_submitted';
        row.result.error =
          error instanceof ArchiveServiceError ||
          (error instanceof Error &&
            /^(issue_transition_readback|(?:service_unavailable: )?capability_receipt_pending)$/.test(error.message))
            ? error.message
            : '未能核对完整回执';
      }
      this.persist(file, row);
      return row.result;
    } finally {
      live.delete(file);
    }
  }
  async run(input: ProjectAction): Promise<unknown> {
    switch (input.action) {
      case 'requirements.access':
        return this.summary(await this.archive.source(input, await this.supportedCatalog()));
      case 'requirements.noticeOptions': {
        const records = await this.noticeRecords(input.records, input.channelId);
        const options = await this.request(
          'project-resources/notifications/preview',
          'POST',
          {
            records,
            channelId: input.channelId,
            card: { resolve: true },
          },
          90_000,
        );
        return noticeOptionsSchema.parse(options);
      }
      case 'requirements.noticeGroups':
        return (await this.noticeTargets(input.records)).groups;
      case 'requirements.accounts':
        return this.accounts();
      case 'requirements.discover':
        return this.discover(input);
      case 'requirements.previewNotice':
        return this.preview(input);
      case 'issues.transitions':
        return this.transitions(input.issueId);
      case 'resources.pending':
        return this.pending().map((row) =>
          row.input.action === 'issues.transition' ? { ...row.result, issueId: row.input.issueId } : row.result,
        );
      case 'resources.receipt': {
        const row = this.read(input.requestId);
        if (!row) throw Error('requirement_operation_missing');
        return this.execute(row);
      }
    }
    // A preview is a single explicit confirmation, even when the UI lost the
    // RPC response and opens it again after a restart.
    const claim =
      input.action === 'requirements.notify'
        ? join(this.root, 'previews', digest(input.preview.previewId) + '.sent')
        : undefined;
    const original = this.read(input.requestId);
    if (original) {
      if (digest(original.input) !== digest(input)) throw Error('request_identity_conflict');
      return this.execute(original);
    }
    const prepared = await this.prepare(input);
    this.current();
    const intent = prepared.intent || digest({ ...input, requestId: undefined });
    const blocked = this.pending().find(
      (row) =>
        row.intent === intent ||
        (input.action === 'issues.transition' &&
          row.input.action === input.action &&
          row.input.issueId === input.issueId),
    );
    if (blocked) return blocked.result;
    if (claim && existsSync(claim)) {
      const prior = this.read(JSON.parse(readFileSync(claim, 'utf8')).requestId);
      if (!prior) throw Error('requirement_operation_missing');
      return this.execute(prior);
    }
    const row: Journal = {
      input,
      intent,
      lookup: prepared.lookup,
      result: {
        requestId: input.requestId,
        action: input.action,
        label: prepared.label,
        state: 'uncertain',
        ...(input.action === 'issues.transition' ? { issueId: input.issueId } : {}),
      },
    };
    this.persist(this.path(input.requestId), row, true);
    if (claim) this.persist(claim, { requestId: input.requestId }, true);
    return this.execute(row, () =>
      this.request(
        prepared.path,
        prepared.method || 'POST',
        prepared.body,
        input.action === 'issues.transition' ||
          input.action === 'requirements.save' ||
          input.action === 'requirements.notify'
          ? 115_000
          : undefined,
      ),
    );
  }
}
