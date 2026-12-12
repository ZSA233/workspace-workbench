import { maxNoticeRecords } from '../../../shared/extensions/project-communications/project-resources';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { TopicsClient } from '../../use-topics';
import { ScrollView } from '../../native-components';
import { removeRequirement, selectedRequirement } from '../../requirement-selection';
import {
  requirementKey,
  requirementRef,
  requirementTitle,
  requirementAttention,
  type RequirementBasket,
  type RequirementDetail,
  type RequirementPage,
  type RequirementSources,
  type RequirementUpdate,
  type ContextMessage,
  type RequirementSource,
} from '../../../shared/extensions/project-communications/requirements';
import { Button, Choice, Label, Row, Search, useColors } from './ui';
import { Check, TopicIcon, TopicRecord } from './topic-ui';
import { RequirementRow } from './requirement-row';
import { RequirementStatusDialog } from './requirement-status-dialog';
import { PendingActions, Picker, problem } from './resource-controls';
import { RequirementSettings } from './requirement-settings';
import { NoticeDialog, RequirementEditor } from './requirement-actions';

type Edit = (change: (current: RequirementBasket) => RequirementBasket) => void;
type Column = { query: string; status: string; record?: RequirementDetail };
const empty: Column = { query: '', status: '' };
export function RequirementsPanel({
  client,
  basket,
  edit,
  locked,
  onSettings,
  onOpenSession,
  onError,
  onContext,
}: {
  client: TopicsClient;
  basket: RequirementBasket;
  edit: Edit;
  locked: boolean;
  onSettings(): void;
  onOpenSession?(id: string): void | Promise<void>;
  onError(message: string): void;
  onContext(message: ContextMessage): void;
}) {
  const c = useColors();
  const [width, setWidth] = useState(0),
    [columns, setColumns] = useState<Record<string, Column>>({});
  const [picker, setPicker] = useState<'source' | 'filter'>(),
    [settings, setSettings] = useState<RequirementSource | 'new'>();
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [updates, setUpdates] = useState<RequirementDetail[]>();
  const [editor, setEditor] = useState<RequirementDetail | 'new'>(),
    [notify, setNotify] = useState(false);
  const active = client.active && !!client.connection?.hasToken;
  const sources = useQuery({
    queryKey: ['requirements-sources', client.scopeKey],
    enabled: active,
    retry: false,
    queryFn: () => client.call<RequirementSources>({ action: 'requirements.sources' }),
    refetchOnWindowFocus: false,
  });
  const pending = useQuery({
    queryKey: ['requirements-operations', client.scopeKey],
    enabled: active,
    retry: false,
    queryFn: () => client.call<RequirementUpdate[]>({ action: 'requirements.operations' }),
    refetchOnWindowFocus: false,
  });
  const source = sources.data?.selected;
  const scope = source?.fingerprint || '';
  const column = columns[scope] || empty;
  const update = (part: Partial<Column>) => setColumns((old) => ({ ...old, [scope]: { ...(old[scope] || empty), ...part } }));
  const [search, setSearch] = useState({ scope: '', query: '' });
  useEffect(() => {
    const timer = setTimeout(() => setSearch({ scope, query: column.query.trim() }), 200);
    return () => clearTimeout(timer);
  }, [column.query, scope]);
  const query = search.scope === scope ? search.query : column.query.trim();
  const list = useInfiniteQuery({
    queryKey: ['requirements-list', client.scopeKey, scope, query, column.status],
    queryFn: ({ pageParam }) =>
      client.call<RequirementPage>({
        action: 'requirements.list',
        source: { bindingId: source!.id, fingerprint: scope },
        query,
        status: column.status,
        cursor: pageParam,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page, pages) =>
      page.next && !pages.slice(0, -1).some((p) => p.next === page.next) ? page.next : undefined,
    enabled: active && !!source,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const items = [...new Map((list.data?.pages.flatMap((page) => page.items) || []).map((row) => [row.id, row])).values()];
  const selected = Object.values(basket);
  const batch = selected.map((item) => item.requirement);
  const pendingWrites = Boolean(pending.data?.length || pending.error);
  const failure = error || sources.error?.message || list.error?.message || pending.error?.message || '';
  useEffect(() => {
    if (client.active) onError(failure);
  }, [client.active, failure, onError]);
  const work = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(problem(err));
    } finally {
      setBusy(false);
    }
  };
  const refresh = () => void work(() => client.refresh());
  const select = async (record: RequirementDetail) => {
    const key = requirementKey(requirementRef(record));
    if (basket[key]) {
      edit((old) => removeRequirement(old, key));
      return;
    }
    const detail = await client.call<RequirementDetail>({
      action: 'requirements.read',
      ...requirementRef(record),
      contexts: true,
    });
    const chosen = selectedRequirement(detail);
    if (!chosen.selection.body && !chosen.selection.assets.length) {
      update({ record });
      return;
    }
    await client.call({ action: 'requirements.capture', ...chosen.selection });
    edit((old) => ({ ...old, [key]: chosen }));
  };
  const open = column.record;
  const wide = width >= 736,
    visibleList = !open || wide;
  const all = !!items.length && items.every((row) => basket[requirementKey(requirementRef(row))]);
  return (
    <View
      testID="requirements-panel"
      style={{ flex: 1, minHeight: 0 }}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    >
      <View style={{ flex: 1, flexDirection: 'row', minHeight: 0 }}>
        <View
          style={{
            display: visibleList ? 'flex' : 'none',
            ...(open && wide ? { width: Math.min(430, width * 0.45), flexShrink: 0 } : { flex: 1 }),
            minHeight: 0,
            minWidth: 0,
            borderRightWidth: open && wide ? 1 : 0,
            borderColor: c.border,
          }}
        >
          <View style={{ padding: 10, gap: 8, borderBottomWidth: 1, borderColor: c.border }}>
            <View style={{ flexDirection: 'row', gap: 4, alignItems: 'center' }}>
              <View style={{ flex: 1, minWidth: 60 }}>
                <Choice
                  id="requirements-source"
                  icon="Table"
                  label={source?.name || '选择需求表'}
                  disabled={busy}
                  onPress={() => setPicker('source')}
                />
              </View>
              <TopicIcon
                id="requirements-refresh"
                icon="RefreshCw"
                label="刷新需求"
                busy={client.refreshing || list.isFetching}
                disabled={busy || list.isFetching}
                onPress={refresh}
              />
              <TopicIcon
                id="requirements-settings"
                icon="Settings"
                label="需求设置"
                disabled={busy || locked}
                onPress={() => setSettings(source || 'new')}
              />
              <TopicIcon
                id="requirements-add"
                icon="Plus"
                label={source ? '新增需求' : '绑定需求表'}
                disabled={busy || locked}
                onPress={() => (source ? setEditor('new') : setSettings('new'))}
              />
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <View style={{ flex: 1, minWidth: 64 }}>
                <Search value={column.query} onChange={(query) => update({ query })} placeholder="搜索需求" />
              </View>
              <Button id="requirements-filter" disabled={!source} icon="ChevronDown" onPress={() => setPicker('filter')}>
                {column.status || '全部状态'}
              </Button>
            </View>
          </View>
          <PendingActions client={client} />
          {pending.data?.map((value) => (
            <Row key={value.requestId}>
              <Label warning>
                待核对 · {value.status}（{value.items.length} 条）
              </Label>
              <Button
                disabled={busy}
                onPress={() =>
                  void work(async () => {
                    await client.call({ action: 'requirements.operation', requestId: value.requestId });
                    await pending.refetch();
                    await client.refresh();
                  })
                }
              >
                核对原回执
              </Button>
            </Row>
          ))}
          <ScrollView testID="requirements-list" style={{ flex: 1, minHeight: 60 }}>
            {sources.isLoading || list.isLoading ? <ActivityIndicator style={{ padding: 20 }} /> : null}
            {!source && !sources.isLoading ? (
              <View style={{ padding: 18, gap: 10 }}>
                <Label muted>选择已有需求表，或按默认模板新建。</Label>
                <Button id="requirements-configure" onPress={() => setPicker('source')}>
                  选择需求表
                </Button>
                <Button id="requirements-new-table" variant="primary" onPress={() => setSettings('new')}>
                  绑定新表
                </Button>
                <Button variant="link" onPress={onSettings}>
                  连接设置
                </Button>
              </View>
            ) : null}
            {source && !list.isLoading && !items.length ? (
              <View style={{ padding: 20 }}>
                <Label muted>本页没有匹配需求</Label>
              </View>
            ) : null}
            {items.map((row) => {
              const ref = requirementRef(row),
                key = requirementKey(ref),
                attention = requirementAttention(row.effectiveStatus);
              const group = row.messages?.[0]?.channelId;
              const origin = client.directory?.channels.find(
                (g) => g.sourceId === row.source.sourceId && g.channelId === group,
              )?.name;
              return (
                <TopicRecord
                  key={key}
                  id={'requirement-' + row.id}
                  selectId={'requirement-select-' + row.id}
                  expandId={'requirement-expand-' + row.id}
                  detailId={'requirement-inline-' + row.id}
                  recordLabel="需求"
                  title={requirementTitle(row)}
                  metadata={['#' + row.id, origin || row.reporter || row.priority].filter(Boolean).join(' · ')}
                  updatedAt={row.updatedAt}
                  status={row.effectiveStatus}
                  selected={Boolean(basket[key])}
                  expanded={open?.id === row.id}
                  attentionOverride={attention === 'done' ? 'settled' : attention === 'active' ? 'active' : 'neutral'}
                  disabled={locked || busy}
                  onSelect={() => void work(() => select(row))}
                  onExpand={() => update({ record: open?.id === row.id ? undefined : row })}
                >
                  {null}
                </TopicRecord>
              );
            })}
            {list.hasNextPage ? (
              <View style={{ padding: 10 }}>
                <Button id="requirements-more" disabled={list.isFetchingNextPage} onPress={() => void list.fetchNextPage()}>
                  更多需求
                </Button>
              </View>
            ) : null}
          </ScrollView>
        </View>
        {open ? (
          <RequirementRow
            key={requirementKey(requirementRef(open))}
            client={client}
            record={open}
            edit={edit}
            selected={basket[requirementKey(requirementRef(open))]}
            locked={locked || busy}
            onExpand={() => update({ record: undefined })}
            onSelect={() => void work(() => select(open))}
            onUpdate={pendingWrites ? undefined : () => setUpdates([open])}
            onEditRecord={setEditor}
            onContext={onContext}
            onOpenSession={onOpenSession}
          />
        ) : null}
      </View>
      {source && visibleList ? (
        <View style={{ padding: 7, borderTopWidth: 1, borderColor: c.border }}>
          {selected.length > maxNoticeRecords ? <Label warning>每次最多向群里汇总 {maxNoticeRecords} 条需求。</Label> : null}
          <Row>
            <Check
              checked={all}
              id="requirements-select-page"
              disabled={!items.length || busy || locked}
              label="选择当前页需求"
              onPress={() =>
                void work(async () => {
                  if (all)
                    edit((old) =>
                      Object.fromEntries(
                        Object.entries(old).filter(([k]) => !items.some((i) => requirementKey(requirementRef(i)) === k)),
                      ),
                    );
                  else
                    for (const row of items
                      .filter((i) => !basket[requirementKey(requirementRef(i))])
                      .slice(0, Math.max(0, 20 - selected.length)))
                      await select(row);
                })
              }
            />
            <Button
              id="requirements-update-selected"
              disabled={!batch.length || batch.length > 20 || busy || locked || pendingWrites}
              onPress={() => setUpdates(batch)}
            >
              改状态{batch.length ? ' · ' + batch.length : ''}
            </Button>
            <View style={{ flex: 1 }} />
            <Button
              id="requirements-notify"
              icon="Send"
              disabled={busy || locked || !selected.length || selected.length > maxNoticeRecords}
              onPress={() => setNotify(true)}
            >
              发送到钉钉
            </Button>
          </Row>
        </View>
      ) : null}
      {picker === 'source' ? (
        <Picker
          label="选择需求表"
          value={source?.id}
          items={[
            ...(sources.data?.items || []).map((item) => ({
              id: item.id,
              name: item.name,
              hint: item.sourceAccountId + ' · ' + item.tableId,
              disabled: !item.enabled,
            })),
            { id: '@add', name: '＋ 绑定新表' },
          ]}
          onClose={() => setPicker(undefined)}
          onChoose={(id) => {
            if (id === '@add') {
              setSettings('new');
              return;
            }
            const item = sources.data?.items.find((s) => s.id === id);
            if (item && item.fingerprint !== source?.fingerprint)
              void work(async () => {
                await client.call({ action: 'requirements.bind', source: item, revision: sources.data!.revision });
                await sources.refetch();
              });
          }}
        />
      ) : null}
      {picker === 'filter' && source ? (
        <Picker
          label="筛选原表状态"
          value={column.status}
          items={['', ...source.statuses].map((id) => ({ id, name: id || '全部状态' }))}
          onClose={() => setPicker(undefined)}
          onChoose={(status) => update({ status })}
        />
      ) : null}
      {settings ? (
        <RequirementSettings
          client={client}
          source={settings === 'new' ? undefined : settings}
          onClose={() => setSettings(undefined)}
          onSaved={() => {
            setSettings(undefined);
            void sources.refetch();
          }}
        />
      ) : null}
      {editor && source ? (
        <RequirementEditor
          client={client}
          source={source}
          record={editor === 'new' ? undefined : editor}
          close={() => setEditor(undefined)}
          saved={() => {
            setEditor(undefined);
            void client.refresh();
          }}
        />
      ) : null}
      {updates && source ? (
        <RequirementStatusDialog
          client={client}
          items={updates}
          onClose={() => {
            setUpdates(undefined);
            void pending.refetch();
          }}
          onResult={refresh}
        />
      ) : null}
      {notify ? <NoticeDialog client={client} selected={selected} close={() => setNotify(false)} /> : null}
    </View>
  );
}
