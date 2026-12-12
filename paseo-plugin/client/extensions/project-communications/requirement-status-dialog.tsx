import { newRequestId } from '../../../shared/extensions/project-communications/project-resources';
import { useState } from 'react';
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
export function RequirementStatusDialog({
  client,
  items,
  onClose,
  onResult,
}: {
  client: TopicsClient;
  items: RequirementDetail[];
  onClose(): void;
  onResult(result: RequirementUpdate): void;
}) {
  const records = items.map(requirementRef);
  const statuses = items[0].source.statuses.filter((status) => items.every((row) => row.source.statuses.includes(status)));
  const [status, setStatus] = useState(''),
    [busy, setBusy] = useState(false),
    [result, setResult] = useState<RequirementUpdate>(),
    [error, setError] = useState('');
  const [requestId] = useState(newRequestId);
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const value = await client.call<RequirementUpdate>(
        result
          ? { action: 'requirements.operation', requestId }
          : { action: 'requirements.update', records, status, requestId },
      );
      setResult(value);
      onResult(value);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setResult((current) => current || { requestId, status, state: 'uncertain', items: [] });
    } finally {
      setBusy(false);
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
          <Button
            id="requirements-status-confirm"
            variant="primary"
            disabled={busy || !status || result?.state === 'verified' || result?.state === 'failed'}
            onPress={() => {
              void submit();
            }}
          >
            {busy ? '核对中' : result ? '核对原回执' : '确认写入原表'}
          </Button>
        </>
      }
    >
      <ScrollView contentContainerStyle={{ padding: 18, gap: 14 }}>
        <Label>仅修改所选需求的状态，不通知群聊。</Label>
        {statuses.length === 0 ? <Label warning>所选表没有相同状态，请分开修改。</Label> : null}
        {items.map((item) => (
          <Label muted key={requirementKey(requirementRef(item))}>
            {item.source.name} · #{item.id} {requirementTitle(item)}
          </Label>
        ))}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {statuses.map((value) => (
            <Button key={value} active={status === value} disabled={busy || Boolean(result)} onPress={() => setStatus(value)}>
              {value}
            </Button>
          ))}
        </View>
        {result ? (
          <>
            <Label>
              {result.state === 'verified'
                ? '已写入并读回确认'
                : result.state === 'failed'
                  ? '更新失败'
                  : '结果待核对，请勿重新提交'}
            </Label>
            {result.items.map((item) => (
              <Label
                key={requirementKey(item.ref)}
                muted
              >{`${item.ref.recordId} · ${item.state === 'verified' ? '已确认' : item.state === 'failed' ? '失败' : '结果未知'}${item.error ? ' · ' + topicError(item.error) : ''}`}</Label>
            ))}
          </>
        ) : null}
        {error ? <Label warning>{topicError(error)}</Label> : null}
      </ScrollView>
    </Dialog>
  );
}
