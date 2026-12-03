import { useState } from 'react';
import { View } from 'react-native';
import type { TopicsClient } from '../../use-topics';
import type { RequirementRef, RequirementUpdate } from '../../../shared/extensions/project-communications/requirements';
import { ScrollView } from '../../native-components';
import { Button, Dialog, Label } from './ui';
import { topicError } from './topic-ui';
export function RequirementStatusDialog({
  client,
  records,
  statuses,
  onClose,
  onResult,
}: {
  client: TopicsClient;
  records: RequirementRef[];
  statuses: string[];
  onClose(): void;
  onResult(result: RequirementUpdate): void;
}) {
  const [status, setStatus] = useState(''),
    [busy, setBusy] = useState(false),
    [result, setResult] = useState<RequirementUpdate>(),
    [error, setError] = useState('');
  const [requestId] = useState(() =>
    'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
      const value = Math.floor(Math.random() * 16);
      return (char === 'x' ? value : (value & 3) | 8).toString(16);
    }),
  );
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const value = await client.call<RequirementUpdate>(
        result ? { action: 'requirements.operation', requestId } : { action: 'requirements.update', records, status, requestId },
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
      onClose={onClose}
      width={520}
      height={460}
      footer={
        <>
          <Button onPress={onClose}>关闭</Button>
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
        <Label>仅修改原表状态；发送到会话不会自动完成需求。</Label>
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
                key={item.ref.recordId}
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
