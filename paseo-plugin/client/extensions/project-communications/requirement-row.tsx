import { ScrollView } from '../../native-components';
import { openExternalUrl } from '@getpaseo/plugin/client';
import { SectionBar } from './resource-controls';
import { requirementUrl, type ContextMessage } from '../../../shared/extensions/project-communications/requirements';
import { useState } from 'react';
import { View } from 'react-native';
import { useQuery, useInfiniteQuery } from '@tanstack/react-query';
import type { TopicsClient } from '../../use-topics';
import { changeRequirementPart } from '../../requirement-selection';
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
  onDetails,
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
  onDetails?(): void;
  locked: boolean;
  onSelect(): void;
  onUpdate?(): void;
  onEditRecord(record: RequirementDetail): void;
  onContext(message: ContextMessage): void;
  onOpenSession?(id: string): void | Promise<void>;
}) {
  const [error, setError] = useState(''),
    [showContext, setShowContext] = useState(false),
    [showHistory, setShowHistory] = useState(false);
  const ref = requirementRef(record),
    key = requirementKey(ref);
  const detail = useQuery({
    queryKey: ['requirements-detail', client.scopeKey, key, record.materialId],
    queryFn: () => client.call<RequirementDetail>({ action: 'requirements.read', ...ref }),
    enabled: client.active && (!record.contentDigest || record.descriptionState !== 'ready'),
    staleTime: 15000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const live = detail.data || record;
  const pinned = selected?.requirement || live;
  const tableMaterialId = pinned.tableMaterialId || pinned.materialId;
  const context = useQuery({
    queryKey: ['requirements-detail', client.scopeKey, key, 'originals', tableMaterialId],
    queryFn: () =>
      client.call<RequirementDetail>({
        action: 'requirements.read',
        ...ref,
        contexts: true,
        tableMaterialId,
      }),
    enabled: client.active && showContext && !pinned.tableMaterialId,
    staleTime: 15000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const value = showContext && !pinned.tableMaterialId ? context.data || pinned : pinned;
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
    enabled: client.active && showHistory,
    staleTime: 15000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const change = (part: string) => edit((basket) => changeRequirementPart(basket, value, part));
  const material = (
    <>
      {selected && tableMaterialId !== live.materialId ? <Label muted>已选材料保持勾选时副本；原表有更新</Label> : null}
      <RequirementContent
        client={client}
        record={value}
        onContext={onContext}
        selection={selected?.selection}
        locked={locked}
        onPart={change}
      />
      {showContext && context.error ? <Label warning>{topicError(context.error.message)}</Label> : null}
      {showContext && !context.isFetching && !context.error && !value.messages?.length && !value.contextError ? (
        <Label muted>没有关联原话</Label>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {!pinned.tableMaterialId ? (
          <Button
            id="requirement-originals"
            disabled={context.isFetching}
            onPress={() => (showContext ? setShowContext(false) : setShowContext(true))}
          >
            {context.isFetching ? '读取中…' : showContext ? '收起原话' : '查看登记原话'}
          </Button>
        ) : null}
        {onDetails ? (
          <Button id={'requirement-open-' + record.id} icon="ArrowUpRight" onPress={onDetails}>
            完整详情
          </Button>
        ) : null}
      </View>
    </>
  );
  if (onDetails)
    return (
      <View style={{ gap: 8 }}>
        {detail.error ? <Label warning>{topicError(detail.error.message)}</Label> : null}
        {material}
      </View>
    );
  return (
    <View testID={'requirement-detail-' + record.id} style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
      <SectionBar title={'需求 #' + record.id} back={onExpand}>
        <Button
          icon="PenLine"
          disabled={locked || detail.isLoading || live.descriptionState !== 'ready'}
          onPress={() => onEditRecord(live)}
        >
          编辑
        </Button>
      </SectionBar>
      <ScrollView contentContainerStyle={{ padding: 14, gap: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Check
            checked={Boolean(selected)}
            disabled={locked}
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
            <Button
              icon="Flag"
              disabled={locked || detail.isLoading || live.descriptionState !== 'ready'}
              onPress={() => onEditRecord(live)}
            >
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

        {material}
        <Row>
          <Button
            id="requirement-history"
            disabled={history.isFetching}
            onPress={() => (showHistory ? void history.refetch() : setShowHistory(true))}
          >
            {history.isFetching ? '读取中…' : showHistory ? '刷新发送记录' : '查看发送记录'}
          </Button>
        </Row>
        {showHistory && history.data?.pages.every((page) => !page.items.length) ? (
          <Label muted>暂无发送记录</Label>
        ) : null}
        {showHistory &&
          history.data?.pages
            .flatMap((page) => page.items)
            .map(({ preview, selected: sent }) => (
              <View key={preview.id} style={{ gap: 7, paddingVertical: 8 }}>
                <Label strong>
                  {preview.state === 'accepted' ? '已发送到会话 · 不代表需求完成' : '投递结果待确认'}
                </Label>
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
        {showHistory && history.hasNextPage ? (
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
