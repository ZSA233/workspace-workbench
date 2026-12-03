import { useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useQuery, useInfiniteQuery } from '@tanstack/react-query';
import type { TopicsClient } from '../../use-topics';
import { changeRequirementPart, removeRequirement } from '../../requirement-selection';
import {
  requirementAttention,
  requirementRef,
  requirementKey,
  requirementTitle,
  type RequirementBasket,
  type RequirementDetail,
  type SelectedRequirement,
} from '../../../shared/extensions/project-communications/requirements';
import type { TopicMaterialPreview } from '../../../shared/extensions/project-communications/topics';
import { Button, Label } from './ui';
import { TopicRecord, topicError } from './topic-ui';
import { RequirementContent, RequirementSelectedMaterial } from './requirement-content';
type Edit = (change: (current: RequirementBasket) => RequirementBasket) => void;
export function RequirementRow({
  client,
  record,
  selected,
  edit,
  expanded,
  onExpand,
  locked,
  onSelect,
  onUpdate,
  onOpenSession,
}: {
  client: TopicsClient;
  record: RequirementDetail;
  selected?: SelectedRequirement;
  edit: Edit;
  expanded: boolean;
  onExpand(): void;
  locked: boolean;
  onSelect(): void;
  onUpdate?(): void;
  onOpenSession?(id: string): void | Promise<void>;
}) {
  const [error, setError] = useState(''),
    [partBusy, setPartBusy] = useState(false);
  const ref = requirementRef(record),
    key = requirementKey(ref);
  const detail = useQuery({
    queryKey: ['requirements-detail', client.scopeKey, key],
    queryFn: () => client.call<RequirementDetail>({ action: 'requirements.read', ...ref }),
    enabled: expanded && client.active,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const history = useInfiniteQuery({
    queryKey: ['requirements-history', client.scopeKey, key],
    queryFn: ({ pageParam }) =>
      client.call<{ items: Array<{ preview: TopicMaterialPreview; selected: SelectedRequirement }>; next?: string }>({
        action: 'requirements.history',
        ...ref,
        cursor: pageParam,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next,
    enabled: expanded && client.active,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const value = selected?.requirement || detail.data;
  const change = async (part: string) => {
    if (partBusy || !value) return;
    setPartBusy(true);
    try {
      setError('');
      const current = selected ? { [key]: selected } : {};
      const next = changeRequirementPart(current, value, part);
      if (next[key]) await client.call({ action: 'requirements.capture', ...next[key].selection });
      edit((basket) => (next[key] ? { ...basket, [key]: next[key] } : removeRequirement(basket, key)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPartBusy(false);
    }
  };
  const attention = requirementAttention(record.effectiveStatus);
  return (
    <TopicRecord
      id={'requirement-' + record.id}
      selectId={'requirement-select-' + record.id}
      expandId={'requirement-expand-' + record.id}
      detailId={'requirement-detail-' + record.id}
      title={requirementTitle(record)}
      metadata={[record.id, record.priority].filter(Boolean).join(' · ')}
      updatedAt={record.updatedAt}
      status={record.effectiveStatus + (record.status ? '' : '（未填）')}
      attentionOverride={attention === 'done' ? 'settled' : attention === 'active' ? 'active' : 'neutral'}
      recordLabel="需求"
      selected={Boolean(selected)}
      expanded={expanded}
      disabled={locked || partBusy}
      {...{ onSelect, onExpand }}
      warning={
        error || detail.error?.message || history.error?.message
          ? topicError(error || detail.error?.message || history.error?.message || '')
          : undefined
      }
    >
      {selected && selected.requirement.materialId !== record.materialId ? (
        <Label muted>已选材料保持勾选时副本；原表有更新</Label>
      ) : null}
      {value ? (
        <RequirementContent
          {...{ client }}
          record={value}
          selection={selected?.selection}
          locked={locked || partBusy}
          onPart={(part) => {
            void change(part);
          }}
        />
      ) : detail.isLoading ? (
        <ActivityIndicator />
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Button disabled={locked || !onUpdate} onPress={() => onUpdate?.()}>
          更新此条状态
        </Button>
        <Button
          onPress={() => {
            void history.refetch();
          }}
        >
          刷新发送记录
        </Button>
      </View>
      {history.data?.pages
        .flatMap((page) => page.items)
        .map(({ preview, selected: sent }) => (
          <View key={preview.id} style={{ gap: 7, paddingVertical: 8 }}>
            <Label strong>{preview.state === 'accepted' ? '已发送到会话 · 不代表需求完成' : '投递结果待确认'}</Label>
            <Label muted>
              {new Date(preview.createdAt).toLocaleString() +
                ' · ' +
                (preview.targetAgentId || preview.targetId || preview.workspaceId || '新会话待确认')}
            </Label>
            <RequirementSelectedMaterial client={client} item={sent} />
            {preview.targetAgentId && onOpenSession ? (
              <Button
                onPress={() => {
                  void Promise.resolve(onOpenSession(preview.targetAgentId!)).catch((e) => setError(String(e)));
                }}
              >
                打开已发送会话
              </Button>
            ) : null}
            {preview.state !== 'accepted' ? (
              <Button
                onPress={() => {
                  void client
                    .call({ action: 'receipt', id: preview.id })
                    .then(() => history.refetch())
                    .catch((e) => setError(String(e)));
                }}
              >
                核对投递回执
              </Button>
            ) : null}
          </View>
        ))}
      {history.hasNextPage ? (
        <Button
          onPress={() => {
            void history.fetchNextPage();
          }}
        >
          更多发送记录
        </Button>
      ) : null}
    </TopicRecord>
  );
}
