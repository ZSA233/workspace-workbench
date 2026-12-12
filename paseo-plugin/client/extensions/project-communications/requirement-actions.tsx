import { useRef, useState } from 'react';
import { View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { openExternalUrl } from '@getpaseo/plugin/client';
import { ScrollView } from '../../native-components';
import type { TopicsClient } from '../../use-topics';
import {
  requirementTitle,
  type RequirementSource,
  type RequirementDetail,
  type SelectedRequirement,
} from '../../../shared/extensions/project-communications/requirements';
import {
  newRequestId,
  noticeTooLong,
  defaultPriorities,
  commonNoticeGroups,
  type NoticePreview,
  type ResourceReceipt,
  type Transition,
} from '../../../shared/extensions/project-communications/project-resources';
import type { IssueDetail } from '../../../shared/extensions/project-communications/issues';
import { Button, Dialog, Field, Row, Label, Section } from './ui';
import { Check } from './topic-ui';
import { isPending, problem, useResourceWrite, WriteResult } from './resource-controls';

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
  const [status, setStatus] = useState(record?.status || (!record ? source.statuses[0] : ''));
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
              ...(source.fieldMap.notes ? { notes } : {}),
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
          <Button variant="primary" disabled={state.busy || (!pending && !description.trim())} onPress={() => void save()}>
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
        {source.fieldMap.notes ? <Field label="补充" value={notes} onChange={setNotes} multiline /> : null}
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
  const groups = commonNoticeGroups(
    frozen.map(({ requirement: { source } }) => ({ ...source, groupGrants: source.groupGrants || [] })),
  );
  const [rows, setRows] = useState<NoticeRow[]>([]),
    [busy, setBusy] = useState(false),
    [confirm, setConfirm] = useState(false);
  const name = (channelId: string) =>
    client.directory?.channels.find((g) => g.channelId === channelId && g.sourceId === frozen[0]?.requirement.source.sourceId)
      ?.name || channelId;
  const submitting = useRef(false);
  const locked = rows.some((r) => r.requestId);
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
            const preview = await client.call<NoticePreview>({
              action: 'requirements.previewNotice',
              channelId: row.channelId,
              records: frozen.map((item) => item.selection),
              ...(row.text.trim() ? { text: row.text.trim() } : {}),
            });
            next[index] = { channelId: row.channelId, preview, text: preview.text };
          } else if (kind === 'send') {
            if (row.requestId) continue;
            if (!row.preview || row.text !== row.preview.text || row.preview.expiresAt <= Date.now())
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
            const result = await client.call<ResourceReceipt>({ action: 'resources.receipt', requestId: row.requestId });
            next[index] = { ...row, result, error: undefined };
          }
        } catch (error) {
          // These checks run in the plugin before the journal claim. A
          // transport failure after dispatch must retain the original ID.
          const rejected =
            kind === 'send' && /requirement_(source_changed|notification_denied|preview_changed)/.test(String(error));
          next[index] = {
            ...next[index],
            error: problem(error),
            ...(kind === 'preview' || rejected ? { preview: undefined, requestId: undefined } : {}),
          };
        }
        setRows([...next]);
      }
    } finally {
      submitting.current = false;
      setBusy(false);
      if (kind !== 'preview') void cache.invalidateQueries({ queryKey: ['resource-pending', client.scopeKey] });
    }
  };
  const ready =
    rows.length > 0 &&
    rows.every((row) => row.preview && row.text === row.preview.text && !row.error && row.preview.expiresAt > Date.now());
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
                busy || !rows.length || rows.some((r) => r.edited && (!r.text.trim() || noticeTooLong(r.text.trim())))
              }
              onPress={() => {
                if (!ready) void mapRows('preview');
                else if (confirm) void mapRows('send');
                else setConfirm(true);
              }}
            >
              {busy ? '处理中' : ready ? (confirm ? '确认发送到 ' + rows.length + ' 个群' : '核对发送') : '生成预览'}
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
        <Label muted>只向共同授权的群发送本次进度汇总。修改文字后需重新生成预览。</Label>
        {!groups.length ? <Label warning>所选需求没有同时获准查看及通知的群，请检查账号和群授权。</Label> : null}
        {groups.map((channelId) => {
          const row = rows.find((v) => v.channelId === channelId);
          return (
            <View key={channelId} style={{ gap: 8 }}>
              <Row>
                <Check
                  label={'选择通知群 ' + name(channelId)}
                  checked={Boolean(row)}
                  disabled={busy || locked}
                  onPress={() => {
                    setConfirm(false);
                    setRows(row ? rows.filter((value) => value !== row) : [...rows, { channelId, text: '' }]);
                  }}
                />
                <Label strong>{name(channelId)}</Label>
              </Row>
              {row && (row.preview || row.text || row.edited) ? (
                locked || confirm || busy ? (
                  <Label>{row.text}</Label>
                ) : (
                  <Field
                    label={'汇总 · ' + name(channelId)}
                    value={row.text}
                    multiline
                    minHeight={126}
                    onChange={(text) =>
                      setRows(rows.map((r) => (r === row ? { ...row, text, edited: true, preview: undefined } : r)))
                    }
                  />
                )
              ) : null}
              {row && noticeTooLong(row.text.trim()) ? <Label warning>汇总超过 12000 字节，请缩短内容。</Label> : null}
              {row ? <WriteResult receipt={row.result} error={row.error} /> : null}
            </View>
          );
        })}
        {confirm ? <Button onPress={() => setConfirm(false)}>返回编辑</Button> : null}
      </ScrollView>
    </Dialog>
  );
}

export function IssueTransition({
  client,
  issue,
  locked,
  refresh,
}: {
  client: TopicsClient;
  issue: IssueDetail;
  locked: boolean;
  refresh: () => void;
}) {
  const [linkError, setLinkError] = useState(false);
  const [open, setOpen] = useState(false),
    [chosen, setChosen] = useState(''),
    [fields, setFields] = useState<Record<string, string>>({});
  const state = useResourceWrite(client);
  const transitions = useQuery({
    queryKey: ['issue-transitions', client.scopeKey, issue.id, issue.version],
    queryFn: () => client.call<Transition>({ action: 'issues.transitions', issueId: issue.id }),
    enabled: client.active,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const data = transitions.data,
    sourceUrl = issue.sourceUrl || data?.sourceUrl;
  const option = data?.items.find((t) => t.id === chosen),
    pending = isPending(state.receipt);
  const submit = async () => {
    if (!data) return;
    const result = await state.run(
      pending
        ? { action: 'resources.receipt', requestId: state.receipt!.requestId }
        : {
            action: 'issues.transition',
            requestId: newRequestId(),
            issueId: issue.id,
            version: data.version,
            status: chosen,
            fields,
          },
    );
    if (result?.state === 'verified') void transitions.refetch();
  };
  const close = () => {
    if (state.busy) return;
    setOpen(false);
    if (state.receipt?.state === 'verified') refresh();
  };
  return (
    <>
      {linkError ? <Label warning>无法打开 TAPD 原站。</Label> : null}
      {sourceUrl ? (
        <Button
          variant="link"
          icon="ArrowUpRight"
          onPress={() => void openExternalUrl(sourceUrl).catch(() => setLinkError(true))}
        >
          在 TAPD 查看
        </Button>
      ) : null}
      {data?.writable && data.items.length ? (
        <Button
          id="issue-change-status"
          disabled={locked}
          onPress={() => {
            if (!pending) {
              state.reset();
              setChosen('');
              setFields({});
            }
            setOpen(true);
          }}
        >
          改状态
        </Button>
      ) : transitions.isFetched ? (
        <Label muted>{data?.reason || '仅支持原站处理'}</Label>
      ) : null}
      {open ? (
        <Dialog
          id="issue-transition"
          title="修改 TAPD 状态"
          onClose={close}
          height={540}
          width={500}
          footer={
            <>
              <Button disabled={state.busy} onPress={close}>
                关闭
              </Button>
              <Button
                variant="primary"
                disabled={
                  state.busy ||
                  locked ||
                  state.receipt?.state === 'verified' ||
                  (!pending && (!option || option.requiredFields?.some((k) => !fields[k]?.trim())))
                }
                onPress={() => void submit()}
              >
                {pending ? '核对原回执' : '确认修改 TAPD'}
              </Button>
            </>
          }
        >
          <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
            <Label strong>{issue.title}</Label>
            <Label muted>当前状态 · {data?.status || issue.status}</Label>
            {data?.items.map((item) => (
              <Button
                key={item.id}
                active={chosen === item.id}
                disabled={pending || state.busy}
                onPress={() => {
                  setChosen(item.id);
                  setFields({});
                }}
              >
                {item.name}
              </Button>
            ))}
            {option?.requiredFields?.map((k) => (
              <Field key={k} label={k} value={fields[k] || ''} onChange={(v) => setFields({ ...fields, [k]: v })} />
            ))}
            <WriteResult {...state} />
          </ScrollView>
        </Dialog>
      ) : null}
    </>
  );
}
