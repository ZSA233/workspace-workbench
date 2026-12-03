import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import type { RequirementBinding } from '../../shared/extensions/project-communications/requirements.ts';
import { fixturePng } from './raster.ts';
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
export function requirementsFixture() {
  const binding: RequirementBinding = {
    id: 'small-changes',
    name: '小修改清单 · 需求池',
    libraryId: 'default',
    kind: 'table',
    sourceId: 'dingtalk:fixture',
    sourceAccountId: 'account-a',
    targetId: 'base',
    tableId: 'requirements',
    revision: 1,
    enabled: true,
    fieldMap: { title: 'title', description: 'rich-description', status: 'status', priority: 'priority', attachments: 'files' },
    statuses: ['待处理', '进行中', '待测试', '待上线', '已上线'],
  };
  const record = (id: string, title: string, status: string) => ({
    id,
    recordId: id,
    title,
    descriptionText: '第一段说明😀\n第二段说明：调整后台按钮与提示',
    descriptionState: 'ready',
    status,
    effectiveStatus: status || '待处理',
    priority: id === 'one' ? '高' : '',
    inlineImages: [
      {
        resourceId: 'inline',
        fieldId: 'rich-description',
        name: '正文截图.png',
        offset: 7,
        state: 'ready',
        mimeType: 'image/png',
      },
    ],
    materials: [{ resourceId: 'attachment', fieldId: 'files', name: '独立附件.png', state: 'ready', mimeType: 'image/png' }],
  });
  const state = {
    bindings: [binding] as RequirementBinding[],
    records: [record('one', '', ''), record('two', '下载提示', '进行中'), record('three', '已上线修改', '已上线')],
    originals: new Map([
      ['inline', fixturePng(40, 90, 200)],
      ['attachment', fixturePng(210, 70, 40)],
    ]),
    operations: new Map<string, Record<string, unknown>>(),
    writes: 0,
    deny: false,
    unavailable: false,
    lostWriteReply: false,
    pageSize: 2,
  };
  return {
    state,
    async handle(req: IncomingMessage, res: ServerResponse, url: URL) {
      const prefix = '/v2/archive/libraries/default/';
      if (!url.pathname.startsWith(prefix)) return false;
      const path = url.pathname.slice(prefix.length);
      if (!path.startsWith('capability-')) return false;
      const send = (value: unknown, status = 200) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({ code: status === 200 ? 0 : status, message: status === 200 ? 'ok' : String(value), data: value }),
        );
      };
      if (state.unavailable) {
        send('archive_route_missing', 404);
        return true;
      }
      if (path === 'capability-bindings') {
        send({ items: [...state.bindings, { ...binding, id: 'foreign', libraryId: 'another', credentialRef: 'never expose' }] });
        return true;
      }
      if (state.deny) {
        send('capability_account_revoked', 403);
        return true;
      }
      const op = /^capability-operations\/([^/]+)(\/reconcile)?$/.exec(path);
      if (op) {
        const value = state.operations.get(op[1]);
        if (!value) send('capability_operation_missing', 404);
        else {
          if (op[2]) value.state = 'verified';
          send(value);
        }
        return true;
      }
      const route = /^capability-bindings\/([^/]+)\/(.*)$/.exec(path);
      if (!route || !state.bindings.some((item) => item.id === route[1])) {
        send('capability_binding_missing', 404);
        return true;
      }
      const rest = route[2];
      if (rest === 'fields') {
        send({
          fields: Object.entries(binding.fieldMap).map(([name, fieldId]) => ({
            fieldId,
            name,
            type: name === 'description' ? 'richText' : name === 'status' ? 'singleSelect' : 'text',
          })),
        });
        return true;
      }
      const file = /^records\/([^/]+)\/attachments\/([^/]+)$/.exec(rest);
      if (file) {
        const data = state.originals.get(file[2]);
        if (!data || !['rich-description', 'files'].includes(url.searchParams.get('fieldId') || ''))
          send('capability_attachment_unavailable', 404);
        else {
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          res.end(data);
        }
        return true;
      }
      if (rest === 'requirements') {
        const offset = Number(url.searchParams.get('cursor') || '0'),
          page = state.records.slice(offset, offset + state.pageSize),
          query = url.searchParams.get('query') || '',
          status = url.searchParams.get('status') || '';
        send({
          items: page.filter(
            (item) =>
              (!query || (item.title + item.descriptionText).includes(query)) && (!status || item.effectiveStatus === status),
          ),
          hasMore: offset + page.length < state.records.length,
          nextCursor: offset + page.length < state.records.length ? String(offset + page.length) : '',
        });
        return true;
      }
      const row = /^requirements\/([^/]+)$/.exec(rest),
        record = row && state.records.find((item) => item.id === row[1]);
      if (!record) {
        send('capability_record_missing', 404);
        return true;
      }
      if (req.method === 'PUT') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const input = JSON.parse(body);
        state.writes++;
        record.status = input.status;
        record.effectiveStatus = input.status;
        const id = hash(JSON.stringify([route[1], input.requestId]));
        const operation = {
          id,
          bindingId: route[1],
          libraryId: 'default',
          state: state.lostWriteReply ? 'uncertain' : 'verified',
        };
        state.operations.set(id, operation);
        if (state.lostWriteReply) {
          state.lostWriteReply = false;
          send('service_response_lost', 504);
        } else send(operation);
      } else send(record);
      return true;
    },
  };
}
