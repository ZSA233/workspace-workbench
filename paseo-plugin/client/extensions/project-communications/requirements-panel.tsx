import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { TopicsClient } from '../../use-topics';
import { retryPaseoRead, paseoReadRetryDelay } from '../../paseo-connection-errors';
import { ScrollView } from '../../native-components';
import { removeRequirement, selectedRequirement } from '../../requirement-selection';
import {
  requirementKey,
  requirementRef,
  type RequirementBasket,
  type RequirementDetail,
  type RequirementPage,
  type RequirementRef,
  type RequirementSources,
  type RequirementUpdate,
} from '../../../shared/extensions/project-communications/requirements';
import { Button, Dialog, Label, Search, ignoreFailure, useColors } from './ui';
import { Check, TopicIcon } from './topic-ui';
import { RequirementRow } from './requirement-row';
import { RequirementStatusDialog } from './requirement-status-dialog';
type Edit = (change: (current: RequirementBasket) => RequirementBasket) => void;
export function RequirementsPanel({
  client,
  basket,
  edit,
  locked,
  onSettings,
  onOpenSession,
  onError,
}: {
  client: TopicsClient;
  basket: RequirementBasket;
  edit: Edit;
  locked: boolean;
  onSettings(): void;
  onOpenSession?(id: string): void | Promise<void>;
  onError(message: string): void;
}) {
  const c = useColors();
  const [query, setQuery] = useState(''),
    [search, setSearch] = useState(''),
    [filter, setFilter] = useState(''),
    [picker, setPicker] = useState<'source' | 'status' | ''>('');
  const [expanded, setExpanded] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [updates, setUpdates] = useState<RequirementRef[]>();
  const active = client.active && Boolean(client.connection?.hasToken);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 200);
    return () => clearTimeout(timer);
  }, [query]);
  const sources = useQuery({
    queryKey: ['requirements-sources', client.scopeKey],
    queryFn: () => client.call<RequirementSources>({ action: 'requirements.sources' }),
    enabled: active,
    retry: retryPaseoRead, retryDelay: paseoReadRetryDelay,
    refetchOnWindowFocus: false,
  });
  const pending = useQuery({
    queryKey: ['requirements-operations', client.scopeKey],
    queryFn: () => client.call<RequirementUpdate[]>({ action: 'requirements.operations' }),
    enabled: active,
    retry: retryPaseoRead, retryDelay: paseoReadRetryDelay,
    refetchOnWindowFocus: false,
  });
  const source = sources.data?.selected;
  const list = useInfiniteQuery({
    queryKey: ['requirements-list', client.scopeKey, source?.fingerprint, search, filter],
    queryFn: ({ pageParam }) =>
      client.call<RequirementPage>({ action: 'requirements.list', query: search, status: filter, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page, pages) =>
      page.next && !pages.slice(0, -1).some((item) => item.next === page.next) ? page.next : undefined,
    enabled: active && Boolean(source),
    retry: retryPaseoRead, retryDelay: paseoReadRetryDelay,
    refetchOnWindowFocus: false,
  });
  const items = [
    ...new Map((list.data?.pages.flatMap((page) => page.items) || []).map((record) => [record.id, record])).values(),
  ];
  const refs = Object.values(basket)
    .filter((item) => item.requirement.source.fingerprint === source?.fingerprint)
    .map((item) => item.selection);
  const refresh = () => {
    setError('');
    ignoreFailure(client.refresh());
  };
  const work = async (operation: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await operation();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const select = async (record: RequirementDetail) => {
    const key = requirementKey(requirementRef(record));
    if (basket[key]) {
      edit((current) => removeRequirement(current, key));
      return;
    }
    const detail = await client.call<RequirementDetail>({ action: 'requirements.read', ...requirementRef(record) }),
      selected = selectedRequirement(detail);
    await client.call({ action: 'requirements.capture', ...selected.selection });
    edit((current) => ({ ...current, [key]: selected }));
  };
  const onResult = () => {
    refresh();
  };
  const pendingWrites = Boolean(pending.data?.length) || Boolean(pending.error);
  const failure = error || sources.error?.message || list.error?.message || pending.error?.message;
  useEffect(() => { onError(failure || ''); return () => onError(''); }, [failure, onError]);
  return (
    <View testID="requirements-panel" style={{ flex: 1, minHeight: 0 }}>
      <View
        style={{
          padding: 10,
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: 6,
          alignItems: 'center',
          borderBottomWidth: 1,
          borderColor: c.border,
        }}
      >
        <View style={{ flex: 1, minWidth: 130 }}>
          <Search value={query} onChange={setQuery} placeholder="搜索需求" />
        </View>
        <Button id="requirements-filter" icon="ListFilter" onPress={() => setPicker('status')}>
          {filter || '全部状态'}
        </Button>
        <TopicIcon
          id="requirements-refresh"
          icon="RefreshCw"
          label="刷新需求"
          busy={client.refreshing || list.isFetching || sources.isFetching || pending.isFetching}
          disabled={client.refreshing || list.isFetching || sources.isFetching || pending.isFetching}
          onPress={refresh}
        />
        <TopicIcon
          id="requirements-source"
          icon="Settings"
          label="需求表配置"
          disabled={busy || pendingWrites}
          onPress={() => setPicker('source')}
        />
      </View>
      {source ? (
        <View style={{ paddingHorizontal: 12, paddingVertical: 6, gap: 5, borderBottomWidth: 1, borderColor: c.border }}>
          <Label muted>{source.name + ' · ' + source.libraryId + ' · ' + source.sourceAccountId}</Label>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <Check
              id="requirements-select-page"
              checked={Boolean(items.length) && items.every((item) => basket[requirementKey(requirementRef(item))])}
              disabled={locked || busy || !items.length}
              label="选择当前页需求"
              onPress={() => {
                void work(async () => {
                  if (items.every((item) => basket[requirementKey(requirementRef(item))]))
                    edit((current) =>
                      Object.fromEntries(
                        Object.entries(current).filter(
                          ([, item]) =>
                            !items.some((record) => requirementKey(requirementRef(record)) === requirementKey(item.selection)),
                        ),
                      ),
                    );
                  else
                    for (const record of items
                      .filter((item) => !basket[requirementKey(requirementRef(item))])
                      .slice(0, Math.max(0, 20 - Object.keys(basket).length)))
                      await select(record);
                });
              }}
            />
            <Label muted>需求</Label>
            <View style={{ flex: 1 }} />
            <Button
              id="requirements-update-selected"
              icon="PenLine"
              disabled={locked || busy || pendingWrites || !refs.length}
              onPress={() => setUpdates(refs)}
            >
              更新所选状态
            </Button>
          </View>
        </View>
      ) : null}
      {pending.data?.map((value) => (
        <View key={value.requestId} style={{ padding: 10, gap: 5 }}>
          <Label warning>{`状态更新待核对：${value.status}（${value.items.length} 条）`}</Label>
          <Button
            disabled={busy}
            onPress={() => {
              void work(async () => {
                await client.call({ action: 'requirements.operation', requestId: value.requestId });
                refresh();
              });
            }}
          >
            核对原回执
          </Button>
        </View>
      ))}
      <ScrollView testID="requirements-list" style={{ flex: 1, minHeight: 70 }}>
        {sources.isLoading || list.isLoading ? <ActivityIndicator style={{ padding: 20 }} /> : null}
        {!source && Boolean(sources.data) && !sources.isLoading ? (
          <View style={{ padding: 24, gap: 12, alignItems: 'center' }}>
            <Label muted>
              {sources.data?.state === 'unavailable'
                ? '档案服务尚未开放需求能力接口'
                : '此项目尚未绑定可用需求表；请先在档案服务配置表及字段'}
            </Label>
            <Button id="requirements-configure" onPress={() => setPicker('source')}>
              选择需求表
            </Button>
            <Button variant="link" onPress={onSettings}>
              连接设置
            </Button>
          </View>
        ) : null}
        {source && !list.isLoading && !items.length && (!list.error || Boolean(list.data)) ? (
          <View style={{ padding: 24 }}>
            <Label muted>本页没有匹配需求</Label>
          </View>
        ) : null}
        {items.map((record) => (
          <RequirementRow
            key={requirementKey(requirementRef(record))}
            {...{ client, record, edit, onOpenSession }}
            selected={basket[requirementKey(requirementRef(record))]}
            expanded={expanded === record.id}
            onExpand={() => setExpanded((current) => (current === record.id ? '' : record.id))}
            locked={locked || busy}
            onSelect={() => {
              void work(() => select(record));
            }}
            onUpdate={!pendingWrites ? () => setUpdates([requirementRef(record)]) : undefined}
          />
        ))}
        {list.hasNextPage ? (
          <View style={{ padding: 10 }}>
            <Button
              id="requirements-more"
              disabled={list.isFetchingNextPage}
              onPress={() => {
                void list.fetchNextPage();
              }}
            >
              更多需求
            </Button>
          </View>
        ) : null}
      </ScrollView>
      {picker ? (
        <Dialog
          title={picker === 'source' ? '选择需求表' : '筛选原表状态'}
          onClose={() => setPicker('')}
          width={560}
          height={480}
        >
          <ScrollView contentContainerStyle={{ padding: 18, gap: 12 }}>
            {picker === 'source' ? (
              <>
                <Label muted>表、字段与钉钉授权由档案服务配置；这里只保存此项目的选择。</Label>
                {sources.data?.items.map((item) => (
                  <View key={item.fingerprint} style={{ gap: 4 }}>
                    <Label muted>{item.libraryId + ' · ' + item.sourceAccountId + ' · ' + item.tableId}</Label>
                    <Button
                      active={item.fingerprint === source?.fingerprint}
                      disabled={!item.enabled || busy || pendingWrites}
                      onPress={() => {
                        void work(async () => {
                          await client.call({ action: 'requirements.bind', source: item, revision: sources.data!.revision });
                          setPicker('');
                          setFilter('');
                          setExpanded('');
                          await sources.refetch();
                        });
                      }}
                    >
                      {item.name + (item.enabled ? '' : '（已停用）')}
                    </Button>
                  </View>
                ))}
                {!sources.data?.items.length ? (
                  <Label muted>没有已配置的需求表；请在档案服务「机器人设置 → 工具 → 基础能力」配置表及当前字段映射。</Label>
                ) : null}
                <Button onPress={refresh}>重新发现配置</Button>
              </>
            ) : (
              ['', ...(source?.statuses || [])].map((value) => (
                <Button
                  key={value}
                  active={filter === value}
                  onPress={() => {
                    setFilter(value);
                    setPicker('');
                  }}
                >
                  {value || '全部状态'}
                </Button>
              ))
            )}
          </ScrollView>
        </Dialog>
      ) : null}
      {updates && source ? (
        <RequirementStatusDialog
          {...{ client }}
          records={updates}
          statuses={source.statuses}
          onResult={onResult}
          onClose={() => {
            setUpdates(undefined);
            void pending.refetch();
          }}
        />
      ) : null}
    </View>
  );
}
