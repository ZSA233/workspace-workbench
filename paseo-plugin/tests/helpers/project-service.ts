import type { IncomingMessage } from 'node:http';
import { createHash } from 'node:crypto';
import type { IssueDetail } from '../../shared/extensions/project-communications/issues.ts';
import type { RequirementBinding } from '../../shared/extensions/project-communications/requirements.ts';
import { templateFields } from '../../shared/extensions/project-communications/project-resources.ts';

export async function readJson(req: IncomingMessage) {
  let value = '';
  for await (const part of req) value += part;
  return JSON.parse(value);
}

export type FixtureBinding = RequirementBinding & {
  accessRevision?: number;
  directGrants?: { userId: string; botId: string; operations: string[] }[];
};
export function projectFixture(bindings: FixtureBinding[]) {
  const operations = new Map<string, unknown>();
  const state = {
    enabled: false,
    delayOnceMs: 0,
    notifications: 0,
    transitions: 0,
    provisions: 0,
    provisionFields: [] as { key: string; name: string }[],
    publications: [] as Record<string, unknown>[],
    rejectPublication: false,
    summaryOffline: false,
    summaryOverrides: {} as Record<string, unknown>,
    loseNext: false,
    holdNext: false,
    writable: true,
    transitionFailure: undefined as { code: number; message: string } | undefined,
    queryFailure: false,
    statusMismatch: false,
    operations,
    drafts: new Map<string, { text: string; channelId: string; sha256: string }>(),
  };
  const columns = templateFields.map((f) => ({ ...f, fieldId: f.key }));
  const target = { nodeId: 'base', url: 'https://alidocs.dingtalk.com/i/nodes/base', readable: true };
  const fieldMap = Object.fromEntries(columns.map((c) => [c.key, c.fieldId]));
  const access = {
    id: 'dingtalk:fixture',
    name: '协作空间',
    enabled: true,
    provider: 'dingtalk',
    status: { authenticated: true, identity: { profile: 'account-a' } },
  };
  async function handle(
    path: string,
    req: IncomingMessage,
    send: (data: unknown, status?: number) => void,
    issues: IssueDetail[],
  ) {
    if (!state.enabled) return false;
    const complete = (key: string, record: unknown) => {
      if (!state.holdNext) operations.set(key, record);
      if (state.loseNext || state.holdNext) send('lost_reply', 504);
      else send(record);
      state.loseNext = state.holdNext = false;
      return true;
    };
    if (path === 'sources') {
      send({ items: [access] });
      return true;
    }
    if (path === 'sources/dingtalk%3Afixture/dingtalk/read') {
      const { operation } = await readJson(req);
      send({
        ...target,
        ...(operation === 'tables.list'
          ? { tables: [{ tableId: 'requirements', name: '需求清单' }] }
          : { fields: columns }),
      });
      return true;
    }
    const transition = /^sources\/tapd%3Aissues\/issues\/(.+)\/transitions$/.exec(path);
    if (transition) {
      const issue = issues.find((i) => i.id === transition[1])!;
      const version = 'platform-' + issue.version;
      if (req.method === 'GET') {
        if (state.queryFailure) {
          send('issue_transition_timeout', 503);
          return true;
        }
        send({
          writable: state.writable,
          version,
          status: issue.status === '已解决' && !state.statusMismatch ? 'resolved' : 'new',
          sourceUrl: issue.sourceUrl,
          items: state.writable ? [{ id: 'resolved', name: '已解决', requiredFields: ['处理说明'] }] : [],
        });
        return true;
      }
      const input = await readJson(req);
      if (state.transitionFailure) {
        const { message, code } = state.transitionFailure;
        state.transitionFailure = undefined;
        send(message, code);
        return true;
      }
      if (!state.writable || input.version !== version || !input.fields?.处理说明) {
        send('status_conflict', 400);
        return true;
      }
      state.transitions++;
      issue.status = '已解决';
      issue.version = 'revision-' + (1 + state.transitions);
      return complete(input.requestId, {
        requestId: input.requestId,
        issueId: issue.id,
        requestedStatus: input.status,
        libraryId: 'default',
        sourceId: 'tapd:issues',
        state: 'verified',
        status: 'resolved',
      });
    }
    if (!path.startsWith('project-resources')) return false;
    if (req.method === 'GET') {
      if (path.endsWith('/access-summary')) {
        const binding = bindings.find((b) => b.id === path.split('/')[1]);
        if (!binding || state.summaryOffline) send('service_unavailable', 503);
        else
          send({
            bindingId: binding.id,
            bindingRevision: binding.revision,
            accessRevision: binding.accessRevision || 0,
            enabled: binding.enabled,
            groups: (binding.groupGrants || []).map((g) => ({ ...g, active: true, label: '产品反馈群' })),
            direct: (binding.directGrants || []).map((g) => ({ ...g, active: true, label: '小林' })),
            ...state.summaryOverrides,
          });
        return true;
      }
      const op = operations.get(path.split('/').at(-1)!);
      if (op) send(op);
      else send('operation_missing', 404);
      return true;
    }
    const input = await readJson(req);
    const { requestId } = input;
    if (path === 'project-resources/provision') {
      state.provisions++;
      state.provisionFields = input.fields;
      return complete(requestId, {
        requestId,
        state: 'verified',
        targetId: target.nodeId,
        tableId: 'requirements',
        url: target.url,
        fields: columns,
        fieldMap,
      });
    }
    if (path === 'project-resources') {
      state.publications.push(input);
      const index = bindings.findIndex((b) => b.id === input.id);
      const existing = bindings[index];
      if (
        state.rejectPublication ||
        input.preserveAccess !== true ||
        input.groupGrants?.length !== 0 ||
        'directGrants' in input
      ) {
        send('project_access_conflict', 409);
        return true;
      }
      const row = {
        ...input,
        libraryId: 'default',
        kind: 'table',
        revision: input.revision + 1,
        groupGrants: existing?.groupGrants || [],
        directGrants: existing?.directGrants || [],
        accessRevision: existing?.accessRevision || 0,
      };
      bindings.splice(index < 0 ? bindings.length : index, 1, row);
      return complete(requestId, row);
    }
    if (path.endsWith('notifications/preview')) {
      const members = [
        { id: 'author', name: '提出甲' },
        { id: 'watch', name: '关注乙' },
        { id: 'extra', name: '测试丙' },
      ];
      const quotes = [
        { id: 'q1', name: '提出甲', senderId: 'author', excerpt: '请补充两项需求', images: 2 },
        { id: 'q2', name: '登记丁', senderId: 'register', excerpt: '请登记', images: 0 },
      ];
      if (input.card?.resolve) {
        send({ version: '1'.repeat(64), members, quotes, author: 'author', defaults: ['author', 'watch'] });
        return true;
      }
      const delay = state.delayOnceMs;
      state.delayOnceMs = 0;
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      const text =
        input.text || input.records.map((r: { recordId: string }) => '#' + r.recordId + ' 进度已更新').join('\n');
      const sha256 = createHash('sha256').update(text).digest('hex');
      const previewId = 'preview-' + state.drafts.size;
      const card = input.card
        ? {
            short: input.card.cardOnly ? '' : '需求 · 待测试',
            body: text,
            link: input.card.link,
            quote: quotes.find((q) => q.id === input.card.quoteId),
            labels: input.card.cardOnly
              ? []
              : members.filter((m) => m.id !== 'extra' || input.card.mentionIds.includes(m.id)).map((m) => m.name),
          }
        : undefined;
      const preview = { previewId, text, sha256, card, channelId: input.channelId, expiresAt: Date.now() + 60000 };
      state.drafts.set(previewId, preview);
      send(preview);
      return true;
    }
    if (path.endsWith('notifications') && state.drafts.get(input.previewId)?.sha256 === input.sha256) {
      state.notifications++;
      return complete(requestId, { requestId, state: 'verified', deliveryState: 'accepted' });
    }
    send('bad_fixture', 400);
    return true;
  }
  return { state, handle };
}
