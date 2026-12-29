import { maxNoticeRecords } from '../../../shared/extensions/project-communications/project-resources';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TopicsClient } from '../../use-topics';
import { FlatList } from '../../native-components';
import { selectedRequirement, toggleRequirementRows, sendableRequirements } from '../../requirement-selection';
import {
  requirementKey,
  requirementViews,
  type RequirementView,
  pendingRequirementWrite,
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
import { EmptyState } from '../../components/empty-state';
import { Button, Choice, Label, Row, Search, useColors } from './ui';
import { Check, TopicIcon, TopicRecord, topicError, incompleteDingTalkResponse } from './topic-ui';
import { RequirementRow } from './requirement-row';
import { RequirementStatusDialog } from './requirement-status-dialog';
import { PendingActions, Picker, problem } from './resource-controls';
import { RequirementSettings } from './requirement-settings';
import { NoticeDialog, RequirementEditor } from './requirement-actions';

type Edit = (change: (current: RequirementBasket) => RequirementBasket) => void;
type Column = { view: RequirementView; query: string; status: string; record?: RequirementDetail; expanded?: string };
const empty: Column = { view: '当前需求', query: '', status: '' };
export function RequirementsPanel({
  client,
  basket,
  edit,
  locked,
  onSettings,
  onOpenSession,
  onError,
  onContext,
  onSend,
}: {
  client: TopicsClient;
  basket: RequirementBasket;
  edit: Edit;
  locked: boolean;
  onSettings(): void;
  onOpenSession?(id: string): void | Promise<void>;
  onError(message: string): void;
  onContext(message: ContextMessage): void;
  onSend(): void;
}) {
  const c = useColors(),
    cache = useQueryClient();
  const [width, setWidth] = useState(0),
    [columns, setColumns] = useState<Record<string, Column>>({});
  const [picker, setPicker] = useState<'source' | 'filter' | 'view'>(),
    [settings, setSettings] = useState<RequirementSource | 'new'>();
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [updates, setUpdates] = useState<RequirementDetail[]>();
  const [editor, setEditor] = useState<RequirementDetail | 'new'>(),
    [notify, setNotify] = useState(false);
  const [recovery, setRecovery] = useState<RequirementUpdate>();
  const active = client.active && !!client.connection?.hasToken;
  const sources = useQuery({
    queryKey: ['requirements-sources', client.scopeKey],
    staleTime: 15_000,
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
  const update = (part: Partial<Column>) =>
    setColumns((old) => ({ ...old, [scope]: { ...(old[scope] || empty), ...part } }));
  const [search, setSearch] = useState({ scope: '', query: '' });
  useEffect(() => {
    const timer = setTimeout(() => setSearch({ scope, query: column.query.trim() }), 200);
    return () => clearTimeout(timer);
  }, [column.query, scope]);
  const query = search.scope === scope ? search.query : column.query.trim();
  const list = useInfiniteQuery({
    queryKey: ['requirements-list', client.scopeKey, scope, query, column.status, column.view],
    staleTime: 15_000,
    queryFn: ({ pageParam }) =>
      client.call<RequirementPage>({
        action: 'requirements.list',
        view: column.view,
        source: { bindingId: source!.id, fingerprint: scope },
        query,
        status: column.status,
        cursor: pageParam,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page, pages) =>
      page.next && !pages.slice(0, -1).some((p) => p.next === page.next) ? page.next : undefined,
    enabled: active && !!source,
    retry: (count, error) => count === 0 && incompleteDingTalkResponse(error.message),
    retryDelay: 750,
    refetchOnWindowFocus: false,
  });
  const items = useMemo(
    () => [...new Map((list.data?.pages.flatMap((page) => page.items) || []).map((row) => [row.id, row])).values()],
    [list.data],
  );
  // Empty filtered pages may still have a cursor. Bound automatic reads
  // and keep the explicit continuation available on large tables.
  useEffect(() => {
    if (active && !items.length && list.hasNextPage && !list.isFetching && !list.error && (list.data?.pages.length ?? 0) < 4)
      void list.fetchNextPage();
  }, [active, items.length, list.hasNextPage, list.isFetching, list.error, list.data, list.fetchNextPage]);
  const syncing = list.failureCount ? '钉钉读取失败，正在重试…' : '正在同步钉钉需求…';
  const recent = active && column.view === '当前需求' && source && !sources.error && !sources.isFetching && !list.data && !query && !column.query && !column.status
    ? sources.data?.recent : undefined;
  const selected = Object.values(basket);
  const visible = new Map(items.map((item) => [requirementKey(requirementRef(item)), item]));
  const batch = selected.map(({ requirement, selection }) => visible.get(requirementKey(selection)) ?? requirement);
  const selectionOnly = selected.length - Object.keys(sendableRequirements(basket)).length;
  const pendingWrites = (rows: RequirementDetail[]) =>
    Boolean(pending.error) || pendingRequirementWrite(pending.data ?? [], rows.map(requirementRef));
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
  const invalidate = (records: RequirementDetail[]) => {
    const tables = new Set(records.map((item) => item.source.fingerprint));
    const keys = new Set(records.map((item) => requirementKey(requirementRef(item))));
    void cache.invalidateQueries({
      predicate: ({ queryKey: [kind, project, id] }) =>
        project === client.scopeKey &&
        ((kind === 'requirements-list' && tables.has(String(id))) ||
          (kind === 'requirements-detail' && keys.has(String(id))) ||
          kind === 'requirements-operations'),
    });
  };
  const refresh = () =>
    void work(async () => {
      await Promise.all(
        [
          'requirements-sources',
          'requirements-operations',
          'requirements-list',
          'requirements-detail',
          'requirements-history',
          'resource-pending',
        ].map((kind) => cache.invalidateQueries({ queryKey: [kind, client.scopeKey] })),
      );
    });
  const select = (rows: RequirementDetail[]) => edit((old) => toggleRequirementRows(old, rows));
  const changeStatus = (rows: RequirementDetail[]) => {
    if (pendingWrites(rows)) {
      setError(pending.error ? problem(pending.error) : '所选需求有待核对的状态修改。请先核对该条回执，或取消选择这条需求。');
      return;
    }
    setError('');
    setRecovery(undefined);
    setUpdates(rows);
  };
  const review = (row: RequirementDetail, key: string) => {
    const picked = basket[key] || selectedRequirement(row);
    if (!sendableRequirements({ [key]: picked })[key]) {
      setError('请展开需求，先选择可发送的正文、原话或附件。');
      update({ record: undefined, expanded: row.id });
      return;
    }
    if (!basket[key]) select([row]);
    setError('');
    onSend();
  };
  const open = column.record && (items.find((row) => row.id === column.record?.id) || column.record);
  const wide = width >= 736,
    visibleList = !open || wide;
  const compactTools = (open && wide ? Math.min(430, width * 0.45) : width) < 432;
  const viewPicker = (
    <View style={{ width: compactTools ? 82 : 100 }}>
      <Choice id="requirements-view" disabled={!source} label={column.view} onPress={() => setPicker('view')} />
    </View>
  );
  const loaded = items.filter((row) => basket[requirementKey(requirementRef(row))]).length;
  const all = loaded > 0 && loaded === items.length;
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
              <View style={{ flex: 1, minWidth: 0 }}>
                {source ? <Choice
                  id="requirements-source"
                  icon="Table"
                  label={source.name}
                  disabled={busy}
                  onPress={() => setPicker('source')}
                /> : <Label strong>需求表</Label>}
              </View>
              {source && !compactTools ? viewPicker : null}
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
              {source && <TopicIcon
                id="requirements-add"
                icon="Plus"
                label="新增需求"
                disabled={busy || locked}
                onPress={() => setEditor('new')}
              />}
            </View>
            {source && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Search value={column.query} onChange={query => update({ query })} placeholder="搜索需求" />
                </View>
                {compactTools && viewPicker}
                <View style={{ width: compactTools ? 82 : 116 }}>
                  <Choice
                    id="requirements-filter"
                    label={column.status || '全部状态'}
                    disabled={!source}
                    onPress={() => setPicker('filter')}
                  />
                </View>
              </View>
            )}
          </View>
          <PendingActions client={client} />
          {recovery ? (
            <View style={{ padding: 8, gap: 4 }}>
              <Label warning={recovery.state !== 'verified'}>
                {recovery.state === 'verified'
                  ? '已写入并读回确认'
                  : recovery.state === 'failed'
                    ? '核对完成，部分或全部未写入'
                    : '仍待核对，请勿重复提交'}
              </Label>
              {recovery.items.map((item) => (
                <Label key={requirementKey(item.ref)} muted>
                  #{item.ref.recordId} · {item.error ? topicError(item.error) : item.observedStatus || '待核对'}
                </Label>
              ))}
              <Button variant="link" onPress={() => setRecovery(undefined)}>
                收起核对结果
              </Button>
            </View>
          ) : null}
          {pending.data?.map((value) => (
            <Row key={value.requestId}>
              <Label warning>
                待核对 · {value.status}（{value.items.length} 条）
              </Label>
              <Button
                disabled={busy}
                onPress={() =>
                  void work(async () => {
                    setRecovery(
                      await client.call<RequirementUpdate>({
                        action: 'requirements.operation',
                        requestId: value.requestId,
                      }),
                    );
                    await Promise.all(
                      ['requirements-list', 'requirements-detail', 'requirements-operations'].map((kind) =>
                        cache.invalidateQueries({ queryKey: [kind, client.scopeKey] }),
                      ),
                    );
                  })
                }
              >
                核对原回执
              </Button>
            </Row>
          ))}
          <FlatList
            testID="requirements-list"
            style={{ flex: 1, minHeight: 60 }}
            data={items}
            keyExtractor={(row) => requirementKey(requirementRef(row))}
            initialNumToRender={16}
            windowSize={5}
            extraData={basket}
            ListHeaderComponent={
              <>
                {recent ? (
                  <View testID="requirements-recent" style={{ padding: 12, gap: 12 }}>
                    <Label muted>只读快照 · {new Date(recent.at).toLocaleTimeString()} · {list.isFetching ? syncing : '同步失败，请刷新'}</Label>
                    {recent.items.map((row, index) => (
                      <View key={index} style={{ gap: 4 }}>
                        <Label>{row.title}</Label>
                        <Label muted>{row.status}</Label>
                      </View>
                    ))}
                  </View>
                ) : sources.isLoading || list.isLoading ? (
                  <View style={{ padding: 20, gap: 8 }}>
                    <ActivityIndicator />
                    <Label muted>{sources.isLoading ? '正在读取需求表…' : syncing}</Label>
                  </View>
                ) : null}
                {!source && !sources.isLoading ? (
                  <EmptyState colors={c} icon="Table" title="尚未选择需求表">
                    <Row>
                      <Button id="requirements-configure" disabled={busy} variant="primary" onPress={() => setPicker('source')}>
                        选择需求表
                      </Button>
                      <Button id="requirements-new-table" disabled={busy || locked} onPress={() => setSettings('new')}>
                        绑定新表
                      </Button>
                    </Row>
                    <Button variant="link" onPress={onSettings}>连接设置</Button>
                  </EmptyState>
                ) : null}
                {source && !list.isLoading && !list.error && !items.length ? (
                  <View style={{ padding: 20 }}>
                    <Label muted>
                      {list.isFetchingNextPage ? '正在查找匹配需求…' : list.hasNextPage ? '本页没有匹配需求，可继续加载' : column.view + '中没有匹配需求'}
                    </Label>
                    {column.view !== '全部需求' && !list.hasNextPage ? (
                      <Button variant="link" onPress={() => update({ view: '全部需求', status: '' })}>
                        在全部需求中查找
                      </Button>
                    ) : null}
                  </View>
                ) : null}
              </>
            }
            renderItem={({ item: row }) => {
              const ref = requirementRef(row),
                key = requirementKey(ref),
                attention = requirementAttention(row.effectiveStatus);
              const group = row.messages?.[0]?.channelId;
              const origin = client.directory?.channels.find(
                (g) => g.sourceId === row.source.sourceId && g.channelId === group,
              )?.name;
              const expanded = column.expanded === row.id;
              const toggle = () => update({ record: undefined, expanded: expanded ? undefined : row.id });
              const details = () => update({ record: row, expanded: undefined });
              return (
                <TopicRecord
                  key={key}
                  id={'requirement-' + row.id}
                  selectId={'requirement-select-' + row.id}
                  expandId={'requirement-expand-' + row.id}
                  detailId={'requirement-inline-' + row.id}
                  recordLabel="需求"
                  title={requirementTitle(row)}
                  metadata={['#' + row.id,
                    row.archivedAt ? '已归档 ' + new Date(row.archivedAt).toLocaleDateString()
                      : row.releasedAt ? '上线 ' + new Date(row.releasedAt).toLocaleDateString() : '',
                    row.notes?.trim() || row.notesReadOnly ? '有补充' : '', origin || row.reporter || row.priority].filter(Boolean).join(' · ')}
                  updatedAt={row.updatedAt}
                  status={row.effectiveStatus}
                  selected={Boolean(basket[key])}
                  expanded={expanded}
                  attentionOverride={attention === 'done' ? 'settled' : attention === 'active' ? 'active' : 'neutral'}
                  disabled={locked || busy}
                  onSelect={() => select([row])}
                  onExpand={toggle}
                  onDetails={details}
                  onStatus={() => changeStatus([row])}
                  onSend={() => review(row, key)}
                >
                  {expanded ? (
                    <RequirementRow
                      client={client}
                      record={row}
                      edit={edit}
                      selected={basket[key]}
                      locked={locked || busy}
                      onExpand={toggle}
                      onDetails={details}
                      onSelect={() => select([row])}
                      onEditRecord={setEditor}
                      onContext={onContext}
                    />
                  ) : null}
                </TopicRecord>
              );
            }}
            ListFooterComponent={
              list.hasNextPage ? (
                <View style={{ padding: 10 }}>
                  <Button
                    id="requirements-more"
                    disabled={list.isFetchingNextPage}
                    onPress={() => void list.fetchNextPage()}
                  >
                    更多需求
                  </Button>
                </View>
              ) : null
            }
          />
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
            onSelect={() => select([open])}
            onUpdate={() => changeStatus([open])}
            onEditRecord={setEditor}
            onContext={onContext}
            onOpenSession={onOpenSession}
          />
        ) : null}
      </View>
      {source && visibleList ? (
        <View style={{ padding: 7, borderTopWidth: 1, borderColor: c.border }}>
          {selectionOnly > 0 ? <Label muted>{selectionOnly} 条未选原文或附件，仅用于状态和汇总</Label> : null}
          {selected.length > loaded ? (
            <Row>
              <Label muted>
                已选 {selected.length} 条，含列表外 {selected.length - loaded} 条
              </Label>
              <Button variant="link" disabled={locked || busy} onPress={() => edit(() => ({}))}>
                清空需求选择
              </Button>
            </Row>
          ) : null}
          {selected.length > maxNoticeRecords ? (
            <Label warning>每次最多向群里汇总 {maxNoticeRecords} 条需求。</Label>
          ) : null}
          <Row>
            <Check
              checked={all}
              mixed={!all && loaded > 0}
              id="requirements-select-page"
              disabled={!items.length || busy || locked}
              label={all ? '取消全选已加载的需求' : '全选已加载的需求'}
              caption={all ? '取消全选' : '全选'}
              onPress={() => select(items)}
            />
            <Button
              id="requirements-update-selected"
              disabled={!batch.length || busy || locked || pendingWrites(batch)}
              onPress={() => changeStatus(batch)}
            >
              批量改状态{batch.length ? ' · ' + batch.length : ''}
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
      {picker === 'view' && source ? (
        <Picker
          label="需求视图"
          value={column.view}
          items={requirementViews.map((id) => ({ id, name: id }))}
          onClose={() => setPicker(undefined)}
          onChoose={(id) => {
            const view = requirementViews.find((item) => item === id);
            if (view) update({ view, status: '', expanded: undefined, record: undefined });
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
          supportsAccess={sources.data?.accessPolicyVersion === 1}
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
            if (editor === 'new')
              void cache.invalidateQueries({ queryKey: ['requirements-list', client.scopeKey, scope] });
            else invalidate([editor]);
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
          onResult={() => invalidate(updates)}
        />
      ) : null}
      {notify ? <NoticeDialog client={client} selected={selected.map((item, i) => ({ ...item, requirement: batch[i] }))} close={() => setNotify(false)} /> : null}
    </View>
  );
}
