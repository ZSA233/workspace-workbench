import { useState } from 'react';
import { View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { ScrollView } from '../../native-components';
import type { TopicsClient } from '../../use-topics';
import { requirementUrl, type RequirementSource } from '../../../shared/extensions/project-communications/requirements';
import {
  defaultInstructions,
  defaultStatuses,
  fieldKeys,
  fieldLabels,
  matchFields,
  newRequestId,
  resourceFieldMap,
  type ResourceColumn,
  type ResourceGrant,
  type ResourceAccount,
  type ResourceDiscovery,
  type FieldKey,
} from '../../../shared/extensions/project-communications/project-resources';
import { Button, Choice, Dialog, Field, Label, Row, Section } from './ui';
import { Check } from './topic-ui';
import { Picker, WriteResult, isPending, problem, useResourceWrite } from './resource-controls';

type Mode = 'link' | 'create';
const operationNames = { read: '查看', create: '登记', append: '补充', notify: '接收汇总' };
type Operation = ResourceGrant['operations'][number];

export function RequirementSettings({
  client,
  source,
  onClose,
  onSaved,
}: {
  client: TopicsClient;
  source?: RequirementSource;
  onClose(): void;
  onSaved(): void;
}) {
  const [page, setPage] = useState<'resource' | 'groups'>('resource');
  const [mode, setMode] = useState<Mode>('link');
  const [accountId, setAccountId] = useState(source?.sourceId || '');
  const [name, setName] = useState(source?.name || ''),
    [tableName, setTableName] = useState('需求清单');
  const [url, setUrl] = useState(source ? requirementUrl(source) : '');
  const [table, setTable] = useState<{ id: string; name: string } | undefined>(
    source ? { id: source.tableId, name: source.name } : undefined,
  );
  const [target, setTarget] = useState(source?.targetId || '');
  const [fields, setFields] = useState<ResourceColumn[]>([]),
    [tables, setTables] = useState<ResourceDiscovery['tables']>([]);
  const [mapping, setMapping] = useState<Partial<Record<FieldKey, string>>>(source?.fieldMap || {});
  const [statuses, setStatuses] = useState(source?.statuses || defaultStatuses);
  const [ambiguous, setAmbiguous] = useState<FieldKey[]>([]);
  const [grants, setGrants] = useState<ResourceGrant[]>(source?.groupGrants || []);
  const [instructions, setInstructions] = useState(source?.instructions || defaultInstructions);
  const [picker, setPicker] = useState<FieldKey | 'table' | 'account'>();
  const [version, setVersion] = useState(source?.skillVersion || '1.0.0');
  const [working, setWorking] = useState(false),
    [error, setError] = useState('');
  const [showFields, setShowFields] = useState(false);
  const [createdId] = useState(() => 'wb_' + newRequestId().replaceAll('-', ''));
  const sameTable = source && target === source.targetId && table?.id === source.tableId;
  const updating = sameTable && source.projectKey;
  const state = useResourceWrite(client);
  const accounts = useQuery({
    queryKey: ['requirements-accounts', client.scopeKey],
    enabled: client.active,
    queryFn: () => client.call<ResourceAccount[]>({ action: 'requirements.accounts' }),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const account =
    accounts.data?.find(
      (item) => item.sourceId === accountId && (!source || item.sourceAccountId === source.sourceAccountId),
    ) || (!accountId && accounts.data?.length === 1 ? accounts.data[0] : undefined);
  const busy = working || state.busy,
    waiting = isPending(state.receipt);
  const accountRef = account && { sourceId: account.sourceId, sourceAccountId: account.sourceAccountId };
  const reset = () => {
    setTarget('');
    setTable(undefined);
    setTables([]);
    setFields([]);
    setMapping({});
    setError('');
    setAmbiguous([]);
    setShowFields(false);
  };
  const apply = (columns: ResourceColumn[], preferred: typeof mapping = {}) => {
    const { mapping: found, ambiguous: uncertain } = matchFields(columns, preferred);
    setFields(columns);
    setMapping(found);
    setAmbiguous(uncertain);
    setStatuses(
      columns.find((f) => f.id === found.status)?.options?.length
        ? columns.find((f) => f.id === found.status)!.options!
        : source?.statuses || defaultStatuses,
    );
    setShowFields(!found.description || !found.status || !!uncertain.length);
  };
  // Only the exact selected table may retain its group grants. Remember its
  // identity while the URL field is being edited or the picker is open.
  const [grantedTable, setGrantedTable] = useState(source ? [source.targetId, source.tableId] : undefined);
  const acceptTarget = (targetId: string, tableId: string) => {
    if (grantedTable && (targetId !== grantedTable[0] || tableId !== grantedTable[1])) setGrants([]);
    setGrantedTable([targetId, tableId]);
    setTarget(targetId);
  };
  const discover = async (chosen?: { id: string; name: string }, adjust = false) => {
    if (!accountRef || busy) return;
    setWorking(true);
    setError('');
    state.reset();
    try {
      let item = chosen;
      if (!item) {
        reset();
        const data = await client.call<ResourceDiscovery>({ action: 'requirements.discover', ...accountRef, url });
        if (!data.tables.length) throw Error('链接中没有可用数据表');
        setTables(data.tables);
        const requested = new URL(url).searchParams.get('tableId');
        item = requested
          ? data.tables.find((t) => t.id === requested)
          : data.tables.length === 1
            ? data.tables[0]
            : undefined;
        if (!item) {
          setPicker('table');
          return;
        }
      }
      setTarget('');
      setTable(item);
      const detail = await client.call<ResourceDiscovery>({
        action: 'requirements.discover',
        ...accountRef,
        url,
        tableId: item.id,
      });
      acceptTarget(detail.targetId, item.id);
      if (!name.trim()) setName(item.name);
      apply(detail.fields, source?.tableId === item.id && source.targetId === detail.targetId ? source.fieldMap : {});
      if (adjust) setShowFields(true);
    } catch (e) {
      setError(problem(e));
    } finally {
      setWorking(false);
    }
  };
  const submit = async () => {
    setError('');
    if (!accountRef || busy) return;
    const requestId = newRequestId();
    if (waiting || (mode === 'create' && !target)) {
      const r = await state.run(
        waiting
          ? { action: 'resources.receipt', requestId: state.receipt!.requestId }
          : { action: 'requirements.provision', requestId, ...accountRef, name, tableName },
      );
      if (r?.state === 'verified') {
        if (r.action === 'requirements.publish') {
          onSaved();
          return;
        }
        if (r.targetId && r.tableId && r.fields) {
          acceptTarget(r.targetId, r.tableId);
          setTable({ id: r.tableId, name: tableName });
          setUrl(r.url || '');
          apply(r.fields, r.fieldMap);
          setMode('link');
        }
      }
      return;
    }
    const mapped = resourceFieldMap.safeParse(mapping);
    if (!mapped.success || !table || !target) {
      setError('请先识别数据表并核对说明和状态字段');
      setPage('resource');
      return;
    }
    const ids = Object.values(mapped.data).filter(Boolean);
    if (new Set(ids).size !== ids.length) {
      setError('同一列不能重复使用');
      return;
    }
    if (!instructions.trim() || instructions.length > 4000 || !version.trim()) {
      setError('请填写版本和 4000 字以内的业务规则');
      setPage('groups');
      return;
    }
    const result = await state.run({
      action: 'requirements.publish',
      requestId,
      resource: {
        ...accountRef,
        id: updating ? source.id : createdId,
        name,
        targetId: target,
        tableId: table.id,
        fieldMap: mapped.data,
        statuses,
        groupGrants: grants.map((g) => ({ ...g, memberIds: g.memberIds?.map((s) => s.trim()).filter(Boolean) })),
        instructions,
        skillVersion: version,
        revision: updating ? source.revision : 0,
        enabled: true,
      },
    });
    if (result?.state === 'verified') onSaved();
  };
  const groups = (client.directory?.channels || []).filter((ch) => ch.sourceId === account?.sourceId);
  const channels = [
    ...new Map([
      ...groups.map((g) => [g.channelId, g.name] as const),
      ...grants
        .filter((g) => !groups.some((c) => c.channelId === g.channelId))
        .map((g) => [g.channelId, g.channelId] as const),
    ]).entries(),
  ];
  const changeGrant = (channelId: string, change: (prev: ResourceGrant) => ResourceGrant) => {
    const next = change(grants.find((g) => g.channelId === channelId) || { channelId, operations: [] });
    setGrants([...grants.filter((g) => g.channelId !== channelId), ...(next.operations.length ? [next] : [])]);
  };
  const provision = mode === 'create' && !target;
  return (
    <Dialog
      id="requirement-settings"
      title="需求设置"
      onClose={() => {
        if (!state.busy) onClose();
      }}
      width={580}
      height={800}
      footer={
        <>
          <Button disabled={state.busy} onPress={onClose}>
            取消
          </Button>
          <Button
            id="requirement-settings-save"
            variant="primary"
            disabled={
              busy ||
              !account ||
              (!waiting && (!name.trim() || (provision ? !tableName.trim() : !target || !table || !statuses.length)))
            }
            onPress={() => void submit()}
          >
            {busy ? '核对中' : waiting ? '核对原回执' : provision ? '新建多维表' : '保存配置'}
          </Button>
        </>
      }
    >
      <View style={{ paddingHorizontal: 14, paddingVertical: 8 }}>
        <Row>
          <Button active={page === 'resource'} onPress={() => setPage('resource')}>
            资源绑定
          </Button>
          <Button active={page === 'groups'} onPress={() => setPage('groups')}>
            群内使用
          </Button>
        </Row>
      </View>
      <ScrollView contentContainerStyle={{ padding: 14, gap: 14 }}>
        {page === 'resource' ? (
          <>
            <Field label="资源名称" value={name} onChange={setName} placeholder="例如 后台小修改" />
            {accounts.isLoading ? (
              <Label muted>读取已授权账号…</Label>
            ) : account ? (
              <Row>
                <View style={{ flex: 1 }}>
                  <Label muted>
                    {account.name} · {account.sourceAccountId}
                  </Label>
                </View>
                {!source && (accounts.data?.length || 0) > 1 ? (
                  <Button disabled={busy || waiting} onPress={() => setPicker('account')}>
                    切换
                  </Button>
                ) : null}
              </Row>
            ) : accounts.data?.length && !source ? (
              <Button onPress={() => setPicker('account')}>选择已授权来源</Button>
            ) : (
              <Label warning>当前来源未授权，请在 Communications 核对钉钉账号。</Label>
            )}
            {!source ? (
              <Row>
                {(['link', 'create'] as const).map((k) => (
                  <Button
                    key={k}
                    active={mode === k}
                    disabled={busy || waiting}
                    onPress={() => {
                      if (k !== mode) {
                        setMode(k);
                        reset();
                        setUrl('');
                        state.reset();
                      }
                    }}
                  >
                    {k === 'link' ? '使用已有表' : '默认模板新建'}
                  </Button>
                ))}
              </Row>
            ) : null}
            {provision ? (
              <>
                <Field label="数据表名称" value={tableName} onChange={setTableName} />
                <Label muted>将在当前账号空间新建多维表。使用平台记录 ID 编号。</Label>
                <Label>
                  {fieldKeys
                    .filter((k) => k !== 'number')
                    .map((k) => fieldLabels[k])
                    .join('、')}
                </Label>
                <Label muted>{defaultStatuses.join(' → ')}</Label>
              </>
            ) : (
              <>
                <Field
                  label="钉钉多维表链接"
                  value={url}
                  onChange={(v) => {
                    if (!busy && !waiting) {
                      setUrl(v);
                      reset();
                    }
                  }}
                  placeholder="粘贴多维表链接"
                />
                <Row>
                  <Button disabled={busy || waiting || !url.trim() || !account} icon="Link" onPress={() => void discover()}>
                    识别链接
                  </Button>
                  {target ? <Label muted>{fields.length ? '已识别 ' + fields.length + ' 列' : '已绑定'}</Label> : null}
                </Row>
                {tables.length || table ? (
                  <Choice
                    id="requirement-table"
                    label={table?.name || '选择数据表'}
                    icon="Table"
                    disabled={busy || waiting}
                    onPress={() => (tables.length ? setPicker('table') : void discover())}
                  />
                ) : null}
                {source && target && !updating ? (
                  <Label muted>
                    {sameTable
                      ? '保存后添加项目绑定，原表及历史仍然保留。'
                      : '将新建项目绑定，请单独设置群授权。原表及历史保持不变。'}
                  </Label>
                ) : null}
                {target ? (
                  <Section
                    title="字段对应"
                    action={
                      <Button
                        variant="link"
                        onPress={() => (fields.length ? setShowFields(!showFields) : void discover(undefined, true))}
                      >
                        {showFields ? '收起' : '调整字段'}
                      </Button>
                    }
                  >
                    {ambiguous.length ? (
                      <Label warning>请核对 {ambiguous.map((k) => fieldLabels[k]).join('、')}</Label>
                    ) : null}
                    {fieldKeys
                      .filter((k) => showFields || mapping[k] || k === 'description' || k === 'status')
                      .map((k) => (
                        <Row key={k}>
                          <Label>
                            {fieldLabels[k]}
                            {k === 'description' || k === 'status' ? ' *' : ''}
                          </Label>
                          <View style={{ flex: 1, minWidth: 110 }}>
                            {showFields ? (
                              <Choice
                                icon="ArrowRight"
                                id={'mapping-' + k}
                                label={
                                  fields.find((f) => f.id === mapping[k])?.name ||
                                  (k === 'number' ? '平台记录 ID' : '选择字段')
                                }
                                disabled={busy || waiting}
                                onPress={() => setPicker(k)}
                              />
                            ) : (
                              <Label muted>→ {fields.find((f) => f.id === mapping[k])?.name || mapping[k] || '待指定'}</Label>
                            )}
                          </View>
                        </Row>
                      ))}
                    <Label muted>
                      默认状态为 {statuses[0]} · {statuses.length} 个状态
                    </Label>
                  </Section>
                ) : null}
              </>
            )}
          </>
        ) : (
          <>
            <Label muted>只处理群内明确 @ 的登记请求。关注群不自动授予权限。</Label>
            {channels.map(([channel, label]) => {
              const grant = grants.find((g) => g.channelId === channel);
              return (
                <Section key={channel} title={label}>
                  <Row>
                    {(Object.keys(operationNames) as Operation[]).map((op) => {
                      const checked = grant?.operations.includes(op) || false;
                      return (
                        <CheckOption
                          key={op}
                          label={operationNames[op]}
                          checked={checked}
                          disabled={busy || waiting}
                          toggle={() =>
                            changeGrant(channel, (old) => ({
                              ...old,
                              operations: checked
                                ? old.operations.filter((k) => k !== op && !(op === 'read' && k === 'notify'))
                                : [...new Set([...old.operations, ...(op === 'notify' ? ['read' as const] : []), op])],
                            }))
                          }
                        />
                      );
                    })}
                  </Row>
                  {grant?.operations.some((k) => k === 'create' || k === 'append') ? (
                    <Field
                      label="限制写入发起人（成员 ID，留空为全群）"
                      value={grant.memberIds?.join(',') || ''}
                      onChange={(v) => changeGrant(channel, (g) => ({ ...g, memberIds: v.split(/[,，]/) }))}
                    />
                  ) : null}
                </Section>
              );
            })}
            {!channels.length ? <Label muted>此来源下暂无可配置群</Label> : null}
            <Field label="Skill 版本" value={version} onChange={setVersion} />
            <Field label="登记、分类和补充规则" value={instructions} multiline onChange={setInstructions} />
          </>
        )}
        {error ? <Label warning>{error}</Label> : null}
        <WriteResult {...state} />
      </ScrollView>
      {picker ? (
        <Picker
          label={picker === 'table' ? '选择数据表' : picker === 'account' ? '已授权来源' : fieldLabels[picker]}
          items={
            picker === 'table'
              ? tables
              : picker === 'account'
                ? (accounts.data || []).map((a) => ({ id: a.sourceId, name: a.name, hint: a.sourceAccountId }))
                : [...(picker === 'description' || picker === 'status' ? [] : [{ id: '', name: '不映射' }]), ...fields]
          }
          value={picker === 'table' ? table?.id : picker === 'account' ? account?.sourceId : mapping[picker]}
          onClose={() => setPicker(undefined)}
          onChoose={(id) => {
            if (picker === 'account') {
              setAccountId(id);
              reset();
              setGrants([]);
            } else if (picker === 'table') void discover(tables.find((t) => t.id === id));
            else {
              setMapping({ ...mapping, [picker]: id || undefined });
              setAmbiguous(ambiguous.filter((k) => k !== picker));
              if (picker === 'status')
                setStatuses(
                  fields.find((f) => f.id === id)?.options?.length
                    ? fields.find((f) => f.id === id)!.options!
                    : defaultStatuses,
                );
            }
          }}
        />
      ) : null}
    </Dialog>
  );
}
function CheckOption({
  label,
  checked,
  toggle,
  disabled,
}: {
  label: string;
  checked: boolean;
  toggle: () => void;
  disabled: boolean;
}) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      <Check label={label} checked={checked} onPress={toggle} disabled={disabled} />
      <Label>{label}</Label>
    </View>
  );
}
