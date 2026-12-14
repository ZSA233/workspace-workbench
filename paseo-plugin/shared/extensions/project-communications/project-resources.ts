import { z } from 'zod';

const key = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const text = z.string().trim().min(1).max(512);
const short = z.string().trim().min(1).max(100);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const identity = z.object({ sourceId: text, sourceAccountId: text });
const reference = z.object({ bindingId: key, fingerprint: digest });
const requestId = z.string().uuid();
export const resourceFieldMap = z.object({
  title: key.optional(),
  description: key,
  status: key,
  priority: key.optional(),
  notes: key.optional(),
  attachments: key.optional(),
  // Retained in the original position for old binding fingerprints and receipts.
  context: key.optional(),
  reporter: key.optional(),
  createdAt: key.optional(),
  number: key.optional(),
});
export const editableFieldMap = resourceFieldMap.omit({ context: true });
export const groupGrant = z.object({
  channelId: text,
  operations: z
    .array(z.enum(['read', 'create', 'append', 'notify']))
    .min(1)
    .max(4),
  memberIds: z.array(text).max(128).optional(),
});
// Only CS edits grants. Keep display fields out of publications and material copies.
const accessEntry = z.object({
  label: z.string().nullish().catch(undefined),
  reason: z.string().nullish().catch(undefined),
  active: z.boolean().default(false),
  operations: z
    .array(text)
    .nullish()
    .transform((v) => v || []),
});
export const tableAccessSummary = z.object({
  bindingId: key,
  bindingRevision: z.number().int().positive(),
  accessRevision: z.number().int().nonnegative().default(0),
  enabled: z.boolean(),
  groups: z
    .array(accessEntry.extend({ channelId: text, memberIds: z.array(text).nullish() }))
    .nullable()
    .transform((v) => v || []),
  direct: z
    .array(accessEntry.extend({ userId: text, botId: text }))
    .nullable()
    .transform((v) => v || []),
});
export type TableAccessSummary = z.infer<typeof tableAccessSummary>;
export const resourcePublication = identity.extend({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,48}$/),
  name: z.string().trim().min(1).max(120),
  targetId: key,
  tableId: key,
  fieldMap: resourceFieldMap,
  statuses: z.array(short).min(1).max(32),
  preserveAccess: z.literal(true),
  instructions: z.string().trim().min(1).max(4000),
  skillVersion: z.string().trim().min(1).max(100),
  enabled: z.boolean(),
  revision: z.number().int().nonnegative(),
});
export const requirementInput = z.object({
  title: z.string().max(4096).optional(),
  description: z.string().max(120000),
  notes: z.string().max(120000).optional(),
  priority: short.optional(),
  status: short.optional(),
});
const issue = z.object({ issueId: digest });
export const maxNoticeRecords = 30;
export const maxNoticeBytes = 12000;
export function noticeTooLong(value: string) {
  return new TextEncoder().encode(value).length > maxNoticeBytes;
}
const noticeText = z
  .string()
  .min(1)
  .max(maxNoticeBytes)
  .refine((text) => !noticeTooLong(text));
const noticeQuote = z.object({
  id: text,
  name: z.string().max(512),
  senderId: text,
  excerpt: z.string().max(2048),
  images: z.number().nonnegative(),
});
export const noticeOptionsSchema = z.object({
  version: digest,
  author: z.string().max(512),
  defaults: z.array(text).max(50),
  members: z.array(z.object({ id: text, name: text })).max(500),
  quotes: z.array(noticeQuote).max(2),
});
export type NoticeOptions = z.infer<typeof noticeOptionsSchema>;
const noticeCardInput = z.object({
  version: digest,
  cardOnly: z.boolean().optional(),
  quoteId: text.optional(),
  mentionIds: z.array(text).max(50),
  link: z.boolean(),
});
export type NoticeCardInput = z.infer<typeof noticeCardInput>;
const notice = z.object({
  card: z
    .object({
      short: z.string().max(512),
      body: z.string().max(32000),
      labels: z.array(text).max(50),
      link: z.boolean(),
      quote: noticeQuote.nullish(),
    })
    .optional(),
  previewId: text,
  sha256: digest,
  channelId: text,
  text: noticeText,
  expiresAt: z.number().positive(),
});
const noticeRecords = z
  .array(reference.extend({ recordId: key }))
  .min(1)
  .max(maxNoticeRecords);
export const resourceActions = [
  reference.extend({ action: z.literal('requirements.access') }),
  z.object({ action: z.literal('requirements.noticeOptions'), records: noticeRecords.length(1), channelId: text }),
  z.object({ action: z.literal('requirements.noticeGroups'), records: noticeRecords }),
  z.object({ action: z.literal('requirements.accounts') }),
  identity.extend({ action: z.literal('requirements.discover'), url: z.string().max(4096), tableId: key.optional() }),
  identity.extend({ action: z.literal('requirements.provision'), name: short, tableName: short, requestId }),
  z.object({ action: z.literal('requirements.publish'), resource: resourcePublication, requestId }),
  reference.extend({
    action: z.literal('requirements.save'),
    recordId: key.optional(),
    expectedDigest: digest.optional(),
    fields: requirementInput,
    requestId,
  }),
  z.object({
    action: z.literal('requirements.previewNotice'),
    records: noticeRecords,
    channelId: text,
    text: noticeText.optional(),
    card: noticeCardInput.optional(),
  }),
  z.object({ action: z.literal('requirements.notify'), preview: notice, requestId }),
  issue.extend({ action: z.literal('issues.transitions') }),
  issue.extend({
    action: z.literal('issues.transition'),
    version: text,
    status: text,
    fields: z.record(text, z.string().max(4000)).optional(),
    requestId,
  }),
  z.object({ action: z.literal('resources.receipt'), requestId }),
  z.object({ action: z.literal('resources.pending') }),
] as const;
export type ProjectAction = z.infer<(typeof resourceActions)[number]>;
export type ResourceGrant = z.infer<typeof groupGrant>;
export type ResourcePublication = z.infer<typeof resourcePublication>;
export type RequirementInput = z.infer<typeof requirementInput>;
export type NoticePreview = z.infer<typeof notice>;
export { notice as noticeSchema };
export type FieldKey = keyof z.infer<typeof editableFieldMap>;
export type ResourceAccount = z.infer<typeof identity> & { name: string };
export type ResourceColumn = { id: string; name: string; type: string; options?: string[] };
export type ResourceDiscovery = {
  targetId: string;
  url: string;
  tables: { id: string; name: string }[];
  fields: ResourceColumn[];
};
export type Transition = {
  writable: boolean;
  status: string;
  version: string;
  sourceUrl?: string;
  reason?: string;
  items: { id: string; name: string; requiredFields?: string[] }[];
};
export type ResourceReceipt = {
  requestId: string;
  action: string;
  label: string;
  state: 'uncertain' | 'dispatching' | 'verified' | 'failed';
  operationId?: string;
  submissionState?: 'not_submitted';
  issueId?: string;
  error?: string;
  recordId?: string;
  status?: string;
  deliveryState?: string;
  channelId?: string;
  bindingId?: string;
  fingerprint?: string;
  targetId?: string;
  tableId?: string;
  url?: string;
  fields?: ResourceColumn[];
  fieldMap?: Partial<ResourcePublication['fieldMap']>;
};
export const defaultStatuses = ['待处理', '进行中', '待测试', '待上线', '已上线'];
export const defaultPriorities = ['高', '普通', '低'];
export const fieldLabels: Record<FieldKey, string> = {
  title: '标题',
  description: '需求说明',
  status: '状态',
  priority: '优先级',
  notes: '补充',
  attachments: '附件',
  reporter: '提出人',
  createdAt: '登记时间',
  number: '编号',
};
export const fieldKeys = Object.keys(fieldLabels) as FieldKey[];
export const templateFields = fieldKeys
  .filter((k) => k !== 'number')
  .map((key) => ({
    key,
    name: fieldLabels[key],
    type:
      key === 'attachments'
        ? 'attachment'
        : key === 'status' || key === 'priority'
          ? 'singleSelect'
          : key === 'description' || key === 'notes'
            ? 'richText'
            : 'text',
    ...(key === 'status' ? { options: defaultStatuses } : key === 'priority' ? { options: defaultPriorities } : {}),
  }));
export const defaultInstructions =
  '仅在群内 @ 助手或已授权的单聊中明确要求登记或补充时写入。结合当前话题、引用和相关讨论整理需求、场景与预期，保留相关原话和附件，在线文档附原链接和要点。尊重明确排除的材料。已有需求只做补充，目标不明确或内容冲突时先询问。';
export function newRequestId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const n = Math.floor(Math.random() * 16);
    return (c === 'x' ? n : (n & 3) | 8).toString(16);
  });
}
const aliases: Record<FieldKey, string[]> = {
  description: [
    '需求描述',
    '详细描述',
    '详情',
    '说明',
    '内容',
    '需求内容',
    '问题描述',
    '正文',
    '描述',
    'description',
    'detail',
  ],
  title: ['需求标题', '需求名称', '事项', '名称', '主题', 'title', 'name'],
  status: ['处理进度', '当前状态', '需求状态', '进度', '处理状态', 'status'],
  priority: ['优先度', '紧急程度', '重要性', 'priority'],
  notes: ['备注', '备注信息', '补充说明', '补充内容', 'notes'],
  attachments: ['附件资料', '文件', '图片', '截图', 'attachments'],
  reporter: ['发起人', '需求提出人', '登记人', '提交人', 'reporter'],
  createdAt: ['提交时间', '创建时间', '录入时间', 'createdat'],
  number: ['需求编号', '序号', '需求id', 'number'],
};
const normalize = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_\-*:：()（）]/g, '');
export function matchFields(columns: ResourceColumn[], prior: Partial<ResourcePublication['fieldMap']> = {}) {
  // A legacy column may be renamed, read-only or gone. Never repurpose it
  // through a name/type heuristic or offer it in the manual picker.
  const fields = columns.filter((f) => f.id !== prior.context && normalize(f.name) !== '来源上下文');
  const mapping: Partial<Record<FieldKey, string>> = {},
    used = new Set<string>(),
    ambiguous: FieldKey[] = [];
  for (const k of fieldKeys) {
    const id = prior[k];
    if (id && fields.some((f) => f.id === id) && !used.has(id)) {
      mapping[k] = id;
      used.add(id);
    }
  }
  for (const k of [
    'description',
    'status',
    ...fieldKeys.filter((k) => !['description', 'status'].includes(k)),
  ] as FieldKey[]) {
    if (mapping[k]) continue;
    const names = [fieldLabels[k], ...aliases[k]].map(normalize);
    const ranked = fields
      .flatMap((f) => {
        if (used.has(f.id)) return [];
        const name = normalize(f.name),
          type = normalize(f.type);
        if (type && /attachment|附件/.test(type) !== (k === 'attachments')) return [];
        if (k === 'status' && type && !/select|选择|单选|status|枚举/.test(type) && !f.options?.length) return [];
        const score =
          name === names[0]
            ? 5
            : names.includes(name)
              ? 4
              : names.some((n) => n.length >= 2 && name.endsWith(n))
                ? 2
                : k === 'attachments' || (k === 'status' && f.options?.some((s) => defaultStatuses.includes(s)))
                  ? 1
                  : 0;
        return score ? [{ id: f.id, score }] : [];
      })
      .sort((a, b) => b.score - a.score);
    if (!ranked.length) continue;
    if (ranked[1]?.score === ranked[0].score) {
      ambiguous.push(k);
      continue;
    }
    mapping[k] = ranked[0].id;
    used.add(ranked[0].id);
  }
  return { mapping, ambiguous, fields };
}
export function commonNoticeGroups(
  sources: (Pick<ResourcePublication, 'sourceId' | 'sourceAccountId'> & { groupGrants: ResourceGrant[] })[],
) {
  const [first] = sources;
  if (!first || sources.some((s) => s.sourceId !== first.sourceId || s.sourceAccountId !== first.sourceAccountId))
    return [];
  return [...new Set(first.groupGrants.map((g) => g.channelId))].filter((channel) =>
    sources.every((s) =>
      s.groupGrants.some(
        (g) => g.channelId === channel && g.operations.includes('read') && g.operations.includes('notify'),
      ),
    ),
  );
}
