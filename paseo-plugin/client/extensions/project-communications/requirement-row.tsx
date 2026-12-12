import { ScrollView } from '../../native-components';
import { openExternalUrl } from '@getpaseo/plugin/client';
import { SectionBar } from './resource-controls';
import { requirementUrl, type ContextMessage } from '../../../shared/extensions/project-communications/requirements';
import { useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useQuery, useInfiniteQuery } from '@tanstack/react-query';
import type { TopicsClient } from '../../use-topics';
import { changeRequirementPart, removeRequirement } from '../../requirement-selection';
import {
  requirementRef,
  requirementKey,
  requirementTitle,
  type RequirementBasket,
  type RequirementDetail,
  type SelectedRequirement,
} from '../../../shared/extensions/project-communications/requirements';
import type { TopicMaterialPreview } from '../../../shared/extensions/project-communications/topics';
import { Button, Label, Row, Section } from './ui';
import { Check, topicError } from './topic-ui';
import { RequirementContent, RequirementSelectedMaterial } from './requirement-content';
type Edit = (change: (current: RequirementBasket) => RequirementBasket) => void;
export function RequirementRow({
  client,
  record,
  selected,
  edit,
  onExpand,
  locked,
  onSelect,
  onUpdate,
  onOpenSession,
  onEditRecord,
  onContext,
}: {
  client: TopicsClient;
  record: RequirementDetail;
  selected?: SelectedRequirement;
  edit: Edit;
  onExpand(): void;
  locked: boolean;
  onSelect(): void;
  onUpdate?(): void;
  onEditRecord(record: RequirementDetail): void;
  onContext(message: ContextMessage): void;
  onOpenSession?(id: string): void | Promise<void>;
}) {
  const [error, setError] = useState(''),
    [partBusy, setPartBusy] = useState(false);
  const ref = requirementRef(record),
    key = requirementKey(ref);
  const detail = useQuery({
    queryKey: ['requirements-detail', client.scopeKey, key],
    queryFn: () => client.call<RequirementDetail>({ action: 'requirements.read', contexts: true, ...ref }),
    enabled: client.active,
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
    enabled: client.active,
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
  const live = detail.data || record;
  return (
    <View testID={'requirement-detail-' + record.id} style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
      <SectionBar title={'需求 #' + record.id} back={onExpand}>
        <Button
          icon="PenLine"
          disabled={locked || !detail.data || live.descriptionState !== 'ready'}
          onPress={() => onEditRecord(live)}
        >
          编辑
        </Button>
      </SectionBar>
      <ScrollView contentContainerStyle={{ padding: 14, gap: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Check
            checked={Boolean(selected)}
            disabled={locked || partBusy}
            label={selected ? '移除本条材料' : '选择本条材料'}
            onPress={onSelect}
          />
          <View style={{ flex: 1 }}>
            <Label large strong>
              {requirementTitle(live)}
            </Label>
          </View>
        </View>
        <Row>
          <Button
            id="requirement-single-status"
            icon="ChevronDown"
            disabled={locked || !onUpdate}
            onPress={() => onUpdate?.()}
          >
            {live.effectiveStatus}
          </Button>
          {live.source.fieldMap.priority ? (
            <Button icon="Flag" disabled={!detail.data || locked} onPress={() => onEditRecord(live)}>
              {live.priority || '优先级'}
            </Button>
          ) : null}
          <Button
            variant="link"
            icon="ArrowUpRight"
            onPress={() => void openExternalUrl(requirementUrl(record.source)).catch(() => setError('无法打开原表'))}
          >
            钉钉原表
          </Button>
        </Row>
        {live.reporter || live.createdAt ? (
          <Label muted>
            {[
              live.reporter && '提出人 ' + live.reporter,
              live.createdAt && '登记于 ' + live.createdAt.replace('T', ' ').slice(0, 16),
            ]
              .filter(Boolean)
              .join(' · ')}
          </Label>
        ) : null}
        {error || detail.error || history.error ? (
          <Label warning>{topicError(error || detail.error?.message || history.error?.message || '')}</Label>
        ) : null}

        {selected && detail.data && selected.requirement.materialId !== detail.data.materialId ? (
          <Label muted>已选材料保持勾选时副本；原表有更新</Label>
        ) : null}
        {value ? (
          <RequirementContent
            {...{ client }}
            record={value}
            onContext={onContext}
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
              <Section title="查看发送副本" collapsible initiallyOpen={false}>
                <RequirementSelectedMaterial client={client} item={sent} />
              </Section>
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
      </ScrollView>
    </View>
  );
}
