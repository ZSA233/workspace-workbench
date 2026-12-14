import { newRequestId } from '../../../shared/extensions/project-communications/project-resources';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import type { TopicsClient } from '../../use-topics';
import {
  requirementTitle,
  requirementRef,
  requirementKey,
  type RequirementDetail,
  type RequirementUpdate,
} from '../../../shared/extensions/project-communications/requirements';
import { ScrollView } from '../../native-components';
import { Button, Dialog, Label } from './ui';
import { topicError } from './topic-ui';

// A provider write can require several remote reads. Keep each host RPC
// short and display progress between groups without weakening write checks.
const rowsPerRequest = 5;
export function RequirementStatusDialog({
  client,
  items,
  onClose,
  onResult,
}: {
  client: TopicsClient;
  items: RequirementDetail[];
  onClose(): void;
  onResult(): void;
}) {
  const records = items.map((item) => ({ ...requirementRef(item), expectedDigest: item.contentDigest }));
  const batches = Math.ceil(items.length / rowsPerRequest);
  const statuses = items[0].source.statuses.filter((status) =>
    items.every((row) => row.source.statuses.includes(status)),
  );
  const [status, setStatus] = useState(''),
    [busy, setBusy] = useState(false),
    [result, setResult] = useState<RequirementUpdate>(),
    [error, setError] = useState('');
  const [ids] = useState(() => Array.from({ length: batches }, () => newRequestId()));
  const [finished, setFinished] = useState<RequirementUpdate['items']>([]);
  const outcomes = [...finished, ...(result?.items || [])];
  const verified = outcomes.filter((item) => item.state === 'verified').length;
  const remaining = records.length - outcomes.length;
  const submitting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const submit = async () => {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    let requestId = result?.requestId || ids[0];
    try {
      if (result) {
        // A recovery click only checks the original receipt, never starts
        // later batches, even if the lost acknowledgement has since arrived.
        const value = await client.call<RequirementUpdate>({ action: 'requirements.operation', requestId });
        setResult(value);
        return;
      }
      let done: RequirementUpdate['items'] = [];
      for (const [index, id] of ids.entries()) {
        if (!mounted.current) return;
        requestId = id;
        const start = index * rowsPerRequest;
        const value = await client.call<RequirementUpdate>({
          action: 'requirements.update',
          records: records.slice(start, start + rowsPerRequest),
          status,
          requestId,
        });
        if (value.state !== 'verified' || index === batches - 1) {
          setResult(value);
          return;
        }
        done = [...done, ...value.items];
        setFinished(done);
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const refused =
        !result &&
        /\b(invalid_capability_status|duplicate_requirement_selection|capability_receipt_pending|requirement_source_changed|resource_status_busy)\b/.test(
          message,
        );
      setError((refused ? '未提交 · ' : '') + topicError(message));
      setResult((current) => current || { requestId, status, state: refused ? 'failed' : 'uncertain', items: [] });
    } finally {
      submitting.current = false;
      setBusy(false);
      if (mounted.current) onResult();
    }
  };
  return (
    <Dialog
      id="requirements-status-dialog"
      title={`更新 ${records.length} 条需求状态`}
      onClose={() => {
        if (!busy) onClose();
      }}
      width={520}
      height={460}
      footer={
        <>
          <Button onPress={onClose} disabled={busy}>
            关闭
          </Button>
          {result?.state !== 'verified' && result?.state !== 'failed' ? (
            <Button
              id="requirements-status-confirm"
              variant="primary"
              disabled={busy || !status}
              onPress={() => {
                void submit();
              }}
            >
              {busy ? '核对中' : result ? '核对原回执' : '确认写入原表'}
            </Button>
          ) : null}
        </>
      }
    >
      <ScrollView contentContainerStyle={{ padding: 18, gap: 14 }}>
        <Label>仅修改所选需求的状态，不通知群聊。</Label>
        {batches > 1 ? (
          <Label muted>
            共 {batches} 批，每批最多 {rowsPerRequest} 条。遇到失败或待核对时停止后续批次。
          </Label>
        ) : null}
        {busy ? <Label muted>{result ? '正在核对原回执…' : '正在写入并读回原表状态，请勿重复提交。'}</Label> : null}
        {busy && batches > 1 ? (
          <Label>
            已确认 {finished.length} / {records.length} 条
          </Label>
        ) : null}
        {statuses.length === 0 ? <Label warning>所选表没有相同状态，请分开修改。</Label> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {statuses.map((value) => (
            <Button
              key={value}
              active={status === value}
              disabled={busy || Boolean(result)}
              onPress={() => setStatus(value)}
            >
              {value}
            </Button>
          ))}
        </View>
        {result ? (
          <>
            <Label>
              {result.state === 'verified' && !remaining
                ? '已写入并读回确认'
                : result.state === 'verified'
                  ? '本批已确认'
                  : result.state === 'failed'
                    ? verified
                      ? '部分更新完成'
                      : '更新失败'
                    : '结果待核对，请勿重新提交'}
            </Label>
            {records.length > 1 ? (
              <Label muted>
                已确认 {verified} / {records.length} 条
              </Label>
            ) : null}
            {remaining > 0 && result.items.length > 0 ? <Label muted>后续 {remaining} 条未提交</Label> : null}
            {outcomes.map((item) => (
              <Label
                key={requirementKey(item.ref)}
                muted={item.state === 'verified'}
                warning={item.state !== 'verified'}
              >
                #{item.ref.recordId} ·{' '}
                {item.state === 'verified'
                  ? item.observedStatus
                    ? '已读回 · ' + item.observedStatus
                    : '已确认'
                  : item.error === 'requirement_update_not_dispatched' || item.submissionState === 'not_submitted'
                    ? '未提交'
                    : item.state === 'failed'
                      ? '失败'
                      : '结果未知'}
                {item.error && item.error !== 'requirement_update_not_dispatched' ? ' · ' + topicError(item.error) : ''}
              </Label>
            ))}
          </>
        ) : null}
        {error ? <Label warning>{error}</Label> : null}
        {!result ? (
          <View style={{ gap: 8 }}>
            {items.map((item) => (
              <Label muted key={requirementKey(requirementRef(item))}>
                {item.source.name} · #{item.id} {requirementTitle(item)} · {item.effectiveStatus}
              </Label>
            ))}
          </View>
        ) : null}
      </ScrollView>
    </Dialog>
  );
}
