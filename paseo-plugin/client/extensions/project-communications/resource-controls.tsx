import { isPaseoConnectionError } from '../../paseo-connection-errors';
import { useRef, useState } from 'react';
import { View, Text } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ScrollView } from '../../native-components';
import type { TopicsClient } from '../../use-topics';
import type {
  ResourceReceipt,
  ProjectAction,
} from '../../../shared/extensions/project-communications/project-resources';
import { Button, Dialog, Label, Row, Search, useColors } from './ui';
import { TopicIcon, topicError } from './topic-ui';

export const problem = (err: unknown) => topicError(err instanceof Error ? err.message : String(err));
export function useResourceWrite(client: TopicsClient, refreshOnSuccess = false) {
  const cache = useQueryClient();
  const running = useRef(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [receipt, setReceipt] = useState<ResourceReceipt>();
  const run = async (input: Extract<ProjectAction, { requestId: string }>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await client.call<ResourceReceipt>(input);
      setReceipt(result);
      if (refreshOnSuccess && result.state === 'verified') void client.refresh();
      return result;
    } catch (e) {
      if (
        input.action !== 'resources.receipt' &&
        (isPaseoConnectionError(e) || /resource_wait_expired/.test(String(e)))
      ) {
        setReceipt({ requestId: input.requestId, label: '待核对', action: input.action, state: 'uncertain' });
      } else setError(problem(e));
    } finally {
      running.current = false;
      setBusy(false);
      void cache.invalidateQueries({ queryKey: ['resource-pending', client.scopeKey] });
    }
  };
  return {
    busy,
    error,
    receipt,
    run,
    reset: () => {
      setReceipt(undefined);
      setError('');
    },
  };
}

export const isPending = (row?: ResourceReceipt) => row?.state === 'dispatching' || row?.state === 'uncertain';
export function usePendingResources(client: TopicsClient) {
  return useQuery({
    queryKey: ['resource-pending', client.scopeKey],
    enabled: client.active,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: () => client.call<ResourceReceipt[]>({ action: 'resources.pending' }),
  });
}
export function PendingActions({
  client,
  issues = false,
  onVerified,
}: {
  client: TopicsClient;
  issues?: boolean;
  onVerified?(receipt: ResourceReceipt): void;
}) {
  const rows = usePendingResources(client);
  const state = useResourceWrite(client, true);
  const pending = rows.data?.filter((row) => row.action.startsWith('issues.') === issues) || [];
  if (!pending.length && !state.error && !state.receipt && !rows.error) return null;
  return (
    <View style={{ padding: 8, gap: 6 }}>
      {rows.error ? (
        <Button variant="link" onPress={() => void rows.refetch()}>
          待核对回执读取失败，点击重试
        </Button>
      ) : null}
      {pending.map((row) => (
        <Row key={row.requestId}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Label warning>{row.label} · 待核对</Label>
          </View>
          <Button
            disabled={state.busy}
            onPress={() =>
              void state.run({ action: 'resources.receipt', requestId: row.requestId }).then((result) => {
                if (result?.state === 'verified') onVerified?.(result);
              })
            }
          >
            核对原回执
          </Button>
        </Row>
      ))}
      <WriteResult {...state} />
      {state.receipt && !isPending(state.receipt) ? <Button onPress={state.reset}>知道了</Button> : null}
    </View>
  );
}
export function WriteResult({ receipt, error }: { receipt?: ResourceReceipt; error?: string }) {
  if (error) return <Label warning>{error}</Label>;
  if (!receipt) return null;
  return (
    <Label warning={receipt.state !== 'verified'}>
      {receipt.state === 'verified'
        ? receipt.deliveryState === 'accepted'
          ? '平台已接收'
          : receipt.deliveryState === 'delivered'
            ? '已送达'
            : receipt.url
              ? '已建表 · ' + receipt.url
              : receipt.status
                ? '已读回 · ' + receipt.status
                : '已确认'
        : isPending(receipt)
          ? '结果待核对，请查原回执。' + (receipt.error ? ' ' + problem(receipt.error) : '')
          : (receipt.submissionState === 'not_submitted' ? '未提交 · ' : '') + problem(receipt.error || '操作失败')}
    </Label>
  );
}

export function Picker({
  label,
  items,
  value,
  onChoose,
  onClose,
}: {
  label: string;
  items: { id: string; name: string; hint?: string; disabled?: boolean }[];
  value?: string;
  onChoose: (id: string) => void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState('');
  const visible = items.filter((t) => (t.name + ' ' + t.id).toLowerCase().includes(filter.trim().toLowerCase()));
  return (
    <Dialog title={label} onClose={onClose} width={440} height={Math.min(600, 140 + items.length * 62)}>
      <ScrollView contentContainerStyle={{ padding: 14, gap: 8 }}>
        {items.length > 8 ? <Search value={filter} onChange={setFilter} placeholder="搜索选项" /> : null}
        {visible.map((item) => (
          <View key={item.id} style={{ gap: 4 }}>
            <Button
              align="start"
              disabled={item.disabled}
              active={value === item.id}
              onPress={() => {
                onChoose(item.id);
                onClose();
              }}
            >
              {item.name}
            </Button>
            {item.hint ? <Label muted>{item.hint}</Label> : null}
          </View>
        ))}
        {!visible.length ? <Label muted>暂无匹配项</Label> : null}
      </ScrollView>
    </Dialog>
  );
}

export function SectionBar({ title, back, children }: { title: string; back: () => void; children?: React.ReactNode }) {
  const c = useColors();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        padding: 8,
        borderBottomWidth: 1,
        borderColor: c.border,
      }}
    >
      <TopicIcon icon="ChevronLeft" label="返回列表" onPress={back} />
      <Text numberOfLines={1} style={{ color: c.foreground, fontWeight: '600', flex: 1, minWidth: 0, fontSize: 15 }}>
        {title}
      </Text>
      {children}
    </View>
  );
}
