import { implementationChanged, suggestedReopen } from './requirement-reopen';
import { CardOptions, CardConfirmation } from './notice-card';
import { noticeBody, noticeTemplate, previewNoticeDraft } from './notice-draft';
import { useRef, useState } from 'react';
import { View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { openExternalUrl } from '@getpaseo/plugin/client';
import { ScrollView } from '../../native-components';
import type { TopicsClient } from '../../use-topics';
import {
  requirementRef,
  requirementTitle,
  type RequirementSource,
  type RequirementDetail,
  type SelectedRequirement,
} from '../../../shared/extensions/project-communications/requirements';
import {
  newRequestId,
  noticeTooLong,
  defaultPriorities,
  type NoticePreview,
  type NoticeOptions,
  type NoticeCardInput,
  type ResourceReceipt,
  type Transition,
} from '../../../shared/extensions/project-communications/project-resources';
import type { IssueDetail, IssueSummary } from '../../../shared/extensions/project-communications/issues';
import { Button, Dialog, Field, Row, Label, Section } from './ui';
import { Check } from './topic-ui';
import { isPending, problem, usePendingResources, useResourceWrite, WriteResult } from './resource-controls';

export function RequirementEditor({
  client,
  source,
  record,
  close,
  saved,
}: {
  client: TopicsClient;
  source: RequirementSource;
  record?: RequirementDetail;
  close: () => void;
  saved: (id?: string) => void;
}) {
  const [title, setTitle] = useState(record?.title || ''),
    [description, setDescription] = useState(record?.description || '');
  const [notes, setNotes] = useState(record?.notes || ''),
    [priority, setPriority] = useState(record?.priority || '');
  const [manualStatus, setStatus] = useState<string>();
  const originalStatus = record?.status || (!record ? source.statuses[0] : '');
  const changed =
    !!record &&
    (implementationChanged(record.description, description) ||
      (Boolean(source.fieldMap.notes) && implementationChanged(record.notes || '', notes)));
  const reopen = !!source.fieldMap.status && suggestedReopen(originalStatus, source.statuses, changed);
  const status = manualStatus ?? (reopen ? '待处理' : originalStatus);
  const state = useResourceWrite(client);
  const pending = isPending(state.receipt);
  const save = async () => {
    const result = await state.run(
      pending
        ? { action: 'resources.receipt', requestId: state.receipt!.requestId }
        : {
            action: 'requirements.save',
            requestId: newRequestId(),
            bindingId: source.id,
            fingerprint: source.fingerprint,
            recordId: record?.id,
            expectedDigest: record?.contentDigest,
            fields: {
              description,
              ...(source.fieldMap.title ? { title } : {}),
              ...(source.fieldMap.notes && !record?.notesReadOnly && (!record || notes !== (record.notes ?? ''))
                ? { notes }
                : {}),
              ...(priority ? { priority } : {}),
              ...(status ? { status } : {}),
            },
          },
    );
    if (result?.state === 'verified') saved(result.recordId);
  };
  return (
    <Dialog
      id="requirement-editor"
      title={record ? '编辑需求' : '新增需求'}
      onClose={() => {
        if (!state.busy) close();
      }}
      width={560}
      height={740}
      footer={
        <>
          <Button onPress={close} disabled={state.busy}>
            取消
          </Button>
          <Button
            variant="primary"
            disabled={state.busy || (!pending && !description.trim())}
            onPress={() => void save()}
          >
            {pending ? '核对原回执' : record ? '保存到原表' : '确认新增'}
          </Button>
        </>
      }
    >
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
        <Label muted>
          {source.name}
          {record ? ' · #' + record.id : ''}
        </Label>
        {source.fieldMap.title ? <Field label="标题" value={title} onChange={setTitle} /> : null}
        <Field label="需求说明" value={description} onChange={setDescription} multiline minHeight={124} />
        {source.fieldMap.notes ? (
          record?.notesReadOnly ? (
            <Label warning>补充含暂不支持的富文本格式，请在原表编辑。保存其他字段时会保留原补充。</Label>
          ) : (
            <Field label="补充" value={notes} onChange={setNotes} multiline minHeight={88} />
          )
        ) : null}
        {reopen ? (
          <View testID="requirement-reopen" style={{ gap: 4 }}>
            <Label strong>
              有新补充 · {originalStatus} → {status}
            </Label>
            <Label muted>
              检测到新增开发内容，建议退回待处理。可在下方改选，保存时一并更新原表和已有卡片，不另发群消息。
            </Label>
          </View>
        ) : changed && originalStatus === '已上线' ? (
          <Label warning>这条需求已上线。请确认是否手动重新开启，或另建需求。</Label>
        ) : null}
        <Label muted>状态</Label>
        <Row>
          {source.statuses.map((value) => (
            <Button key={value} active={status === value} onPress={() => setStatus(value)}>
              {value}
            </Button>
          ))}
        </Row>
        {source.fieldMap.priority ? (
          <>
            <Label muted>优先级</Label>
            <Row>
              {[...new Set([...defaultPriorities, ...(priority ? [priority] : [])])].map((value) => (
                <Button key={value} active={priority === value} onPress={() => setPriority(value)}>
                  {value}
                </Button>
              ))}
            </Row>
          </>
        ) : null}
        <WriteResult {...state} />
      </ScrollView>
    </Dialog>
  );
}

type NoticeRow = {
  channelId: string;
  text: string;
  edited?: boolean;
  preview?: NoticePreview;
  result?: ResourceReceipt;
  error?: string;
  requestId?: string;
};
export function NoticeDialog({
  client,
  selected,
  close,
}: {
  client: TopicsClient;
  selected: SelectedRequirement[];
  close: () => void;
}) {
  const cache = useQueryClient();
  const [frozen] = useState(() => selected);
  const records = frozen.map((item) => requirementRef(item.requirement));
  const targets = useQuery({
    queryKey: [
      'requirements-notice-groups',
      client.scopeKey,
      records.map((r) => [r.bindingId, r.fingerprint, r.recordId]),
    ],
    enabled: client.active,
    queryFn: () => client.call<string[]>({ action: 'requirements.noticeGroups', records }),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnMount: 'always',
    gcTime: 0,
  });
  const groups = targets.error || targets.isFetching ? [] : targets.data || [];
  const [template] = useState(() => noticeTemplate(frozen.map((item) => item.requirement)));
  const [drafted, setDrafted] = useState(false);
  const [note, setNote] = useState('');
  const [rows, setRows] = useState<NoticeRow[]>([]),
    [busy, setBusy] = useState(false),
    [confirm, setConfirm] = useState(false);
  const name = (channelId: string) =>
    client.directory?.channels.find(
      (g) => g.channelId === channelId && g.sourceId === frozen[0]?.requirement.source.sourceId,
    )?.name || channelId;
  const submitting = useRef(false);
  const locked = rows.some((r) => r.requestId);
  const [plain, setPlain] = useState(false),
    [picking, setPicking] = useState(false),
    [summary, setSummary] = useState(true);
  const [choice, setChoice] = useState<NoticeCardInput>();
  const single = records.length === 1 && rows.length === 1;
  const channel = single ? rows[0].channelId : '';
  const cardMode = single && !plain;
  const options = useQuery({
    queryKey: ['requirement-notice-options', client.scopeKey, records, channel],
    enabled: client.active && cardMode && groups.includes(channel) && !locked,
    queryFn: () => client.call<NoticeOptions>({ action: 'requirements.noticeOptions', records, channelId: channel }),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const card: NoticeCardInput | undefined =
    cardMode && options.data && !options.error
      ? (choice ?? { version: options.data.version, quoteId: options.data.quotes[0]?.id, link: true, mentionIds: [] })
      : undefined;
  const description = frozen[0]?.requirement.description.trim().replace(/\s+/gu, ' ') || '';
  const excerpt = Array.from(description).slice(0, 240).join('') + (Array.from(description).length > 240 ? '…' : '');
  const draftText = cardMode && summary && excerpt ? template + '\n\n' + excerpt : template;
  const resetPreview = () => {
    setConfirm(false);
    setRows((old) => old.map((r) => ({ ...r, preview: undefined, error: undefined })));
  };
  const mapRows = async (kind: 'preview' | 'send' | 'check') => {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setConfirm(false);
    const next = rows.slice();
    try {
      for (const [index, row] of rows.entries()) {
        try {
          if (kind === 'preview') {
            if (row.requestId) continue;
            const draft = await previewNoticeDraft(
              row.text,
              note,
              (text) =>
                client.call<NoticePreview>({
                  action: 'requirements.previewNotice',
                  channelId: row.channelId,
                  records,
                  ...(text ? { text } : {}),
                  ...(card ? { card } : {}),
                }),
              !!card || row.edited === true,
            );
            next[index] = { channelId: row.channelId, edited: row.edited, ...draft };
          } else if (kind === 'send') {
            if (row.requestId) continue;
            if (!row.preview || noticeBody(row.text, note) !== row.preview.text || row.preview.expiresAt <= Date.now())
              throw Error('requirement_preview_changed');
            const requestId = newRequestId();
            next[index] = { ...row, requestId };
            setRows([...next]);
            const result = await client.call<ResourceReceipt>({
              action: 'requirements.notify',
              requestId,
              preview: row.preview,
            });
            next[index] = { ...row, requestId: result.requestId, result };
          } else if (row.requestId && (!row.result || isPending(row.result))) {
            const result = await client.call<ResourceReceipt>({
              action: 'resources.receipt',
              requestId: row.requestId,
            });
            next[index] = { ...row, result, error: undefined };
          }
        } catch (error) {
          // These checks run in the plugin before the journal claim. A
          // transport failure after dispatch must retain the original ID.
          const rejected =
            kind === 'send' &&
            /requirement_(source_changed|notification_denied|preview_changed|notice_check_failed)/.test(String(error));
          next[index] = {
            ...next[index],
            error: problem(error),
            ...(kind === 'preview' || rejected ? { preview: undefined, requestId: undefined } : {}),
          };
        }
        setRows([...next]);
      }
    } finally {
      if (kind === 'preview') setConfirm(next.every((r) => r.preview && !r.error && r.preview.expiresAt > Date.now()));
      submitting.current = false;
      setBusy(false);
      if (kind !== 'preview') void cache.invalidateQueries({ queryKey: ['resource-pending', client.scopeKey] });
    }
  };
  const ready =
    rows.length > 0 &&
    rows.every(
      (row) =>
        row.preview &&
        noticeBody(row.text, note) === row.preview.text &&
        !row.error &&
        row.preview.expiresAt > Date.now(),
    );
  const needsCheck = rows.some((r) => r.requestId && (!r.result || isPending(r.result)));
  return (
    <Dialog
      id="requirement-notice"
      title="发送到钉钉"
      onClose={() => {
        if (!busy) close();
      }}
      width={600}
      height={740}
      footer={
        <>
          <Button onPress={close} disabled={busy}>
            {locked ? '完成' : '取消'}
          </Button>
          {locked ? (
            needsCheck ? (
              <Button disabled={busy} onPress={() => void mapRows('check')}>
                核对原回执
              </Button>
            ) : null
          ) : (
            <Button
              variant="primary"
              disabled={
                busy ||
                !rows.length ||
                (drafted && cardMode && (!card || options.isFetching)) ||
                rows.some((r) => !groups.includes(r.channelId)) ||
                rows.some((r) => (r.edited && !r.text.trim()) || noticeTooLong(noticeBody(r.text, note)))
              }
              onPress={() => {
                if (!drafted) {
                  setRows(rows.map((r) => (r.edited ? r : { channelId: r.channelId, text: r.text || draftText })));
                  setDrafted(true);
                } else if (!ready) void mapRows('preview');
                else if (confirm) void mapRows('send');
                else setConfirm(true);
              }}
            >
              {busy
                ? '正在核对钉钉…'
                : confirm && ready
                  ? '确认发送到 ' + rows.length + ' 个群'
                  : drafted
                    ? '核对发送'
                    : '生成预览'}
            </Button>
          )}
        </>
      }
    >
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }}>
        <Section title={'已选需求 · ' + frozen.length} collapsible initiallyOpen={false}>
          {frozen.map((item) => (
            <Label key={item.selection.materialId}>
              {item.requirement.source.name} · {requirementTitle(item.requirement)}
            </Label>
          ))}
        </Section>
        <Label muted>
          单条需求选择一个群时，可由群机器人发送引用回复和订阅卡片。批量或多群只发送文字汇总，不引用或提醒成员。
        </Label>
        {drafted && !confirm && !locked ? (
          <Label muted>
            {busy
              ? '正在核对需求和机器人权限，尚未发送。'
              : '本地预览来自所选需求。编辑或添加补充后将保留当前文字，请核对状态。确认发送前会展示最终正文。'}
          </Label>
        ) : null}
        {targets.isFetching ? (
          <Label muted>正在核对群授权…</Label>
        ) : targets.error ? (
          <Button onPress={() => void targets.refetch()}>读取授权失败，点击重试</Button>
        ) : !groups.length ? (
          <Label warning>所选需求没有同时获准查看及通知的群，请检查账号和群授权。</Label>
        ) : null}
        {(locked || confirm ? rows.map((row) => row.channelId) : groups).map((channelId) => {
          const row = rows.find((v) => v.channelId === channelId);
          return (
            <View key={channelId} style={{ gap: 8 }}>
              <Row>
                <Check
                  label={'选择通知群 ' + name(channelId)}
                  checked={Boolean(row)}
                  disabled={busy || locked || confirm}
                  onPress={() => {
                    setConfirm(false);
                    setDrafted(false);
                    setChoice(undefined);
                    setPicking(false);
                    setPlain(false);
                    setSummary(true);
                    const next = row ? rows.filter((value) => value !== row) : [...rows, { channelId, text: '' }];
                    setRows(
                      next.map((r) => ({ ...r, text: r.edited ? r.text : '', preview: undefined, error: undefined })),
                    );
                  }}
                />
                <Label strong>{name(channelId)}</Label>
              </Row>
              {row && single && !locked && !confirm && !busy ? (
                <View style={{ gap: 8 }}>
                  <Check
                    label="发送订阅卡片"
                    caption="发送交互式订阅卡片"
                    checked={cardMode}
                    onPress={() => {
                      setPlain(!plain);
                      setDrafted(false);
                      setPicking(false);
                      setRows([{ channelId, edited: row.edited, text: row.edited ? row.text : '' }]);
                    }}
                  />
                  {cardMode ? (
                    <>
                      {options.error ? (
                        <>
                          <Label warning>{problem(options.error)}</Label>
                          <Button
                            onPress={() => {
                              setChoice(undefined);
                              resetPreview();
                              void options.refetch();
                            }}
                          >
                            重新核对通知成员
                          </Button>
                        </>
                      ) : card && options.data ? (
                        <CardOptions
                          options={options.data}
                          value={card}
                          picking={picking}
                          pick={setPicking}
                          change={(v) => {
                            setChoice(v);
                            resetPreview();
                          }}
                        />
                      ) : (
                        <Label muted>正在核对原消息和通知成员…</Label>
                      )}
                      {row.error && options.data ? (
                        <Button
                          onPress={() => {
                            setChoice(undefined);
                            resetPreview();
                            void options.refetch();
                          }}
                        >
                          刷新原消息和通知成员
                        </Button>
                      ) : null}
                      {excerpt && !row.edited ? (
                        <Check
                          label="附需求摘要"
                          caption="附需求摘要"
                          checked={summary}
                          onPress={() => {
                            setSummary(!summary);
                            setDrafted(false);
                            setRows([{ channelId, text: '' }]);
                          }}
                        />
                      ) : null}
                    </>
                  ) : (
                    <Label warning>仅发送普通文字，不会引用、@ 或发送订阅卡片。</Label>
                  )}
                </View>
              ) : null}
              {row && (row.preview || row.text || row.edited) ? (
                locked || confirm || busy ? (
                  row.preview?.card ? (
                    <CardConfirmation card={row.preview.card} />
                  ) : (
                    <Label>{row.preview?.text ?? noticeBody(row.text, note)}</Label>
                  )
                ) : (
                  <>
                    <Field
                      label={'汇总 · ' + name(channelId)}
                      value={row.text}
                      multiline
                      minHeight={96}
                      onChange={(text) => {
                        setDrafted(false);
                        setRows(
                          rows.map((r) =>
                            r === row ? { ...row, text, edited: true, error: undefined, preview: undefined } : r,
                          ),
                        );
                      }}
                    />
                    {row.edited ? (
                      <Button
                        variant="link"
                        onPress={() => {
                          setDrafted(false);
                          setRows(rows.map((r) => (r === row ? { channelId, text: '' } : r)));
                        }}
                      >
                        恢复默认模板
                      </Button>
                    ) : null}
                  </>
                )
              ) : null}
              {row && drafted && note.trim() && !locked && !busy && !confirm ? (
                <View style={{ gap: 4 }}>
                  <Label muted>含补充的完整预览</Label>
                  <Label>{noticeBody(row.text, note)}</Label>
                </View>
              ) : null}
              {row && noticeTooLong(noticeBody(row.text, note)) ? (
                <Label warning>汇总与补充合计超过 12000 字节，请缩短内容。</Label>
              ) : null}
              {row ? <WriteResult receipt={row.result} error={row.error} /> : null}
            </View>
          );
        })}
        {!locked && !confirm && !busy && groups.length ? (
          <View style={{ gap: 6 }}>
            <Field
              id="requirement-notice-note"
              label="我的补充（选填）"
              placeholder="例如：请重点测试提现前后的钻石余额和提现记录。"
              multiline
              minHeight={84}
              value={note}
              onChange={(value) => {
                setDrafted(false);
                if (card && !card.cardOnly && value === note + '@') {
                  setPicking(true);
                  return;
                }
                setNote(value);
                setRows((current) => current.map((r) => ({ ...r, preview: undefined, error: undefined })));
              }}
            />
            <Label muted>补充会另起一段，附在每个所选群的汇总末尾。留空只发汇总，不修改需求表。</Label>
          </View>
        ) : null}
        {confirm ? <Button onPress={() => setConfirm(false)}>返回编辑</Button> : null}
      </ScrollView>
    </Dialog>
  );
}

export function IssueTransition({
  client,
  issue,
  locked,
  close,
  onObserved,
}: {
  client: TopicsClient;
  issue: IssueSummary;
  locked: boolean;
  close(): void;
  onObserved(status: string, verified: boolean): void;
}) {
  const [linkError, setLinkError] = useState(false);
  const [choice, setChoice] = useState<{ id: string; version: string }>();
  const [fields, setFields] = useState<Record<string, string>>({});
  const state = useResourceWrite(client);
  const unresolved = usePendingResources(client);
  const receipt =
    state.receipt || unresolved.data?.find((r) => r.action === 'issues.transition' && r.issueId === issue.id);
  // Only this explicitly opened dialog asks TAPD for current transitions.
  // Never use the archived issue version as the platform version.
  const transitions = useQuery({
    queryKey: ['issue-transitions', client.scopeKey, issue.id],
    queryFn: () => client.call<Transition>({ action: 'issues.transitions', issueId: issue.id }),
    enabled: client.active,
    retry: false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
  });
  const detail = useQuery({
    queryKey: ['archive-issue', client.scopeKey, issue.id, issue.version],
    queryFn: () => client.call<IssueDetail>({ action: 'issues.read', issueId: issue.id, version: issue.version }),
    enabled: client.active && !transitions.isFetching && !transitions.data?.sourceUrl,
    staleTime: 20000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const data = transitions.isFetching || transitions.error ? undefined : transitions.data;
  const sourceUrl = data?.sourceUrl || detail.data?.sourceUrl;
  const option = choice?.version === data?.version ? data?.items.find((t) => t.id === choice?.id) : undefined;
  const pending = isPending(receipt);
  const verified = receipt?.state === 'verified';
  const blocked =
    state.busy || locked || verified || !!state.error || receipt?.state === 'failed' || !!unresolved.error;
  const submit = async () => {
    if (blocked && !pending) return;
    let result: ResourceReceipt | undefined;
    if (pending && receipt) {
      result = await state.run({ action: 'resources.receipt', requestId: receipt.requestId });
    } else {
      if (!data?.writable || !option) return;
      result = await state.run({
        action: 'issues.transition',
        requestId: newRequestId(),
        issueId: issue.id,
        version: data.version,
        status: option.id,
        fields,
      });
    }
    if (result?.state === 'verified' && result.status) onObserved(result.status, true);
  };
  const retryRead = () => {
    state.reset();
    setChoice(undefined);
    setFields({});
    void transitions.refetch();
  };
  const done = () => {
    if (state.busy) return;
    if (!receipt && data?.status) onObserved(data.status, false);
    close();
  };
  const writable = !!(data?.writable && data.items.length);
  return (
    <Dialog
      id="issue-transition"
      title="修改 TAPD 状态"
      onClose={done}
      height={480}
      width={500}
      footer={
        <>
          <Button disabled={state.busy} onPress={done}>
            关闭
          </Button>
          {pending || (writable && !verified) ? (
            <Button
              variant="primary"
              disabled={
                state.busy ||
                (!pending && (blocked || !option || option.requiredFields?.some((k) => !fields[k]?.trim())))
              }
              onPress={() => void submit()}
            >
              {state.busy ? '处理中…' : pending ? '核对原回执' : '确认修改 TAPD'}
            </Button>
          ) : null}
        </>
      }
    >
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
        <Label strong>
          {issue.number} · {issue.title}
        </Label>
        {transitions.isFetching ? <Label muted>正在向 TAPD 查询最新状态和可用流转…</Label> : null}
        {transitions.error ? <Label warning>流转查询失败 · {problem(transitions.error)}</Label> : null}
        {data?.status && !verified ? <Label muted>平台当前状态 · {data.status}</Label> : null}
        {data && !writable ? (
          <Label muted>
            {data.reason ? problem(data.reason) : data.writable ? '当前没有可用流转' : '仅支持原站处理'}
          </Label>
        ) : null}
        {sourceUrl ? (
          <Button
            variant="link"
            icon="ArrowUpRight"
            align="start"
            onPress={() => void openExternalUrl(sourceUrl).catch(() => setLinkError(true))}
          >
            在 TAPD 查看
          </Button>
        ) : null}
        {linkError ? <Label warning>无法打开 TAPD 原站。</Label> : null}
        {data && writable && !verified && !pending
          ? data.items.map((item) => (
              <Button
                key={item.id}
                active={option?.id === item.id}
                disabled={blocked}
                onPress={() => {
                  setChoice({ id: item.id, version: data.version });
                  setFields({});
                }}
              >
                {item.name}
              </Button>
            ))
          : null}
        {option?.requiredFields?.length && !pending && !verified ? <Label muted>请填写以下必填项</Label> : null}
        {option && !pending && !verified
          ? option.requiredFields?.map((k) => (
              <Field key={k} label={k} value={fields[k] || ''} onChange={(v) => setFields({ ...fields, [k]: v })} />
            ))
          : null}
        {state.busy ? (
          <Label muted>{pending ? '正在核对原回执…' : '正在核对权限、写入 TAPD 并读回状态，请勿重复提交。'}</Label>
        ) : null}
        <WriteResult receipt={receipt} error={state.error} />
        {unresolved.error ? <Button onPress={() => void unresolved.refetch()}>读取原回执失败，点击重试</Button> : null}
        {(state.error || state.receipt?.state === 'failed' || transitions.error || (choice && !option && data)) &&
        !pending &&
        !verified ? (
          <Button disabled={state.busy || transitions.isFetching} onPress={retryRead}>
            重新查询流转
          </Button>
        ) : null}
        {verified ? <Label muted>已请求刷新列表。归档可能稍后同步，以本次平台读回为准。</Label> : null}
      </ScrollView>
    </Dialog>
  );
}
