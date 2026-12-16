import { readJson, type FixtureBinding } from './project-service.ts';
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
    fieldMap: {
      title: 'title',
      description: 'rich-description',
      status: 'status',
      priority: 'priority',
      attachments: 'files',
    },
    statuses: ['待处理', '进行中', '待测试', '待上线', '已上线'],
  };
  const makeRow = (id: string, title: string, status: string) => ({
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
    bindings: [binding] as FixtureBinding[],
    missingFields: new Set<string>(),
    accessPolicyVersion: 1 as number|undefined,
    records: [makeRow('one', '', ''), makeRow('two', '下载提示', '进行中'), makeRow('three', '已上线修改', '已上线')],
    originals: new Map([
      ['inline', fixturePng(40, 90, 200)],
      ['attachment', fixturePng(210, 70, 40)],
    ]),
    operations: new Map<string, Record<string, unknown>>(),
    delayOnceMs: 0,
    writes: 0,
    deny: false,
    unavailable: false,
    contextAccount: 'account-a',
    directRecordId: '',
    inputs: [] as Record<string, unknown>[],
    preflightFailure: '',
    lostWriteReply: false,
    rejectNext: undefined as { code: number; message: string } | undefined,
    pageSize: 2,
  };
  return {
    state,
    async handle(req: IncomingMessage, res: ServerResponse, url: URL, extended = false, video?: Buffer) {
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
        send({
          accessPolicyVersion: state.accessPolicyVersion,
          items: [...state.bindings, { ...binding, id: 'foreign', libraryId: 'another', credentialRef: 'never expose' }],
        });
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
      const source = state.bindings.find((b) => b.id === route[1])!;
      const project = (item: (typeof state.records)[number]) =>
        extended
          ? {
              ...item,
              contentDigest: hash(JSON.stringify(item)),
              reporter: '小林',
              createdAt: '2026-12-12T10:00:00+08:00',
              inlineImages: item.inlineImages.map((image) => ({ ...image, fieldId: source.fieldMap.description })),
              materials: item.materials.map((asset) => ({ ...asset, fieldId: source.fieldMap.attachments })),
              attachments: 'attachments' in item ? item.attachments : item.materials,
            }
          : item;
      if (extended && rest.includes('/contexts')) {
        const direct = rest.split('/')[1] === state.directRecordId;
        const image = state.originals.get('attachment');
        if (rest.endsWith('/contexts')) {
          const message = {
            id: 'message-1',
            version: 'version-message-1',
            createdAt: Date.parse('2026-11-22T14:32:00+08:00'),
            sender: '小林',
            text: '文件列表出现长错误提示后，目录被往下挤了。',
            assets: [
              { id: 'image-1', name: '群聊截图.png', mimeType: 'image/png', kind: 'image', state: 'ready' },
              { id: 'clip', name: '复现场景.mp4', mimeType: 'video/mp4', kind: 'video', state: 'ready' },
              { id: 'report', name: '场景说明.pdf', mimeType: 'application/pdf', kind: 'file', state: 'ready' },
            ],
          };
          const personal = {
            id: 'turn-1',
            version: 'version-turn-1',
            createdAt: message.createdAt,
            sender: '小林',
            text: '请登记下载提示的需求，参考 https://alidocs.dingtalk.com/i/nodes/example?tableId=demo',
            assets: [
              {
                id: 'archive-original',
                resourceId: 'attachment',
                name: '原话图片.png',
                state: 'ready',
                mimeType: 'image/png',
                sha256: image && createHash('sha256').update(image).digest('hex'),
              },
            ],
          };
          send({
            items: [
              {
                id: direct ? 'direct-context' : 'quote',
                origin: direct ? 'direct' : undefined,
                channelId: direct ? 'internal-direct-id' : 'feedback',
                sourceId: source.sourceId,
                sourceAccountId: state.contextAccount,
                anchorId: direct ? personal.id : message.id,
                messages: direct ? [personal] : [message, message],
              },
            ],
          });
        } else {
          const asset = rest.split('/').at(-1);
          if (direct && asset === 'archive-original' && image) {
            res.writeHead(200, { 'Content-Type': 'image/png' });
            res.end(image);
            return true;
          }
          res.writeHead(200, {
            'Content-Type': asset === 'clip' ? 'video/mp4' : asset === 'report' ? 'application/pdf' : 'image/png',
          });
          res.end(asset === 'clip' ? video : asset === 'report' ? Buffer.from('%PDF-1.7\n%%EOF') : fixturePng(70, 130, 100));
        }
        return true;
      }
      if (rest === 'fields') {
        send({
          fields: Object.entries(source.fieldMap)
            .filter(([, fieldId]) => !state.missingFields.has(fieldId))
            .map(([name, fieldId]) => ({
              fieldId,
              name,
              type: name === 'description' ? 'richText' : name === 'status' ? 'singleSelect' : 'text',
              readOnly: name === 'context',
            })),
        });
        return true;
      }
      const file = /^records\/([^/]+)\/attachments\/([^/]+)$/.exec(rest);
      if (file) {
        const data = state.originals.get(file[2]);
        if (
          !data ||
          !['rich-description', 'files', 'description', 'attachments'].includes(url.searchParams.get('fieldId') || '')
        )
          send('capability_attachment_unavailable', 404);
        else {
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          res.end(data);
        }
        return true;
      }
      if (extended && rest === 'requirements' && req.method === 'POST') {
        const input = await readJson(req);
        state.inputs.push(input);
        state.writes++;
        const row = makeRow('row' + state.writes, input.title || '', input.status || '待处理');
        Object.assign(row, {
          descriptionText: input.description,
          notes: input.notes,
          priority: input.priority,
          inlineImages: [],
          materials: [],
        });
        state.records.unshift(row);
        const id = hash(JSON.stringify([source.id, input.requestId]));
        const op = { id, bindingId: source.id, recordId: row.id, state: 'verified' };
        state.operations.set(id, op);
        send(op);
        return true;
      }
      if (rest === 'requirements') {
        const delay = state.delayOnceMs;
        state.delayOnceMs = 0;
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        const offset = Number(url.searchParams.get('cursor') || '0'),
          page = state.records.slice(offset, offset + state.pageSize),
          query = url.searchParams.get('query') || '',
          status = url.searchParams.get('status') || '';
        send({
          items: page
            .filter(
              (item) =>
                (!query || (item.title + item.descriptionText).includes(query)) &&
                (!status || item.effectiveStatus === status),
            )
            .map(project),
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
        if (state.rejectNext) {
          const rejection = state.rejectNext;
          state.rejectNext = undefined;
          req.resume();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(rejection));
          return true;
        }
        let body = '';
        for await (const chunk of req) body += chunk;
        const input = JSON.parse(body);
        if (state.preflightFailure) {
          const id = hash(JSON.stringify([route[1], input.requestId]));
          const receipt = {
            id, bindingId: route[1], recordId: record.id, libraryId: 'default',
            state: 'failed', submissionState: 'not_submitted', error: state.preflightFailure,
          };
          state.preflightFailure = '';
          state.operations.set(id, receipt);
          send(receipt);
          return true;
        }
        state.writes++;
        state.inputs.push(input);
        if (input.status) record.status = record.effectiveStatus = input.status;
        if (input.description !== undefined) record.descriptionText = input.description;
        if (input.title !== undefined) record.title = input.title;
        if (input.notes !== undefined) Object.assign(record, { notes: input.notes });
        const id = hash(JSON.stringify([route[1], input.requestId]));
        const operation = {
          id,
          bindingId: route[1],
          recordId: record.id,
          libraryId: 'default',
          state: state.lostWriteReply ? 'uncertain' : 'verified',
        };
        state.operations.set(id, operation);
        if (state.lostWriteReply) {
          state.lostWriteReply = false;
          send('service_response_lost', 504);
        } else send(operation);
      } else send(project(record));
      return true;
    },
  };
}
