import { useEffect, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import type { OrganizerJob, OrganizerRun, OrganizerSnapshot, OrganizerTarget } from '../shared/organizer';
import { sessionJobProgress } from '../shared/session-progress';
import { Button, Dialog, Label, Row, Section, useColors } from './extensions/project-communications/ui';
import { ScrollView } from './native-components';
import { organizerErrorLabel } from './organizer-errors';
import type { SessionWorkspaceRow } from './session-workspace-order';
import type { useOrganizer } from './use-organizer';

type Props = {
  target: OrganizerTarget;
  rows: SessionWorkspaceRow[];
  organizer: ReturnType<typeof useOrganizer>;
  job?: OrganizerJob;
  active?: OrganizerJob;
  state?: NonNullable<OrganizerSnapshot['previewStates']>[string];
  error: string;
  busy: boolean;
  onClose(): void;
  onRefresh(): void;
  onApply(id: string): void;
};
const explain = (value: string) => organizerErrorLabel(value, '本次更新未完成，请重试');

/** Only an open, current preview can offer an apply action. The last successful
 * job and its timing are displayed independently on the session page. */
export function SessionTitlePreview({
  target,
  rows,
  organizer,
  job,
  active,
  state,
  error,
  busy,
  onClose,
  onRefresh,
  onApply,
}: Props) {
  const c = useColors(),
    session = target.session,
    preview = session?.preview;
  const [evidence, setEvidence] = useState(false);
  const staleError = ['organizer_source_changed', 'organizer_preview_changed', 'organizer_settings_changed'].some(
    (code) => error === code || error === organizerErrorLabel(code),
  );
  const expired =
    job?.state === 'complete' &&
    (!job.result?.previewReady ||
      !preview ||
      !rows.length ||
      (!!state && state !== 'ready') ||
      (!!job.result.previewId && job.result.previewId !== preview.id) ||
      (!!target.pendingWrite && target.pendingWrite.id !== preview.reviewedWriteId) ||
      staleError);
  const ready = !!preview && job?.state === 'complete' && !expired;
  const unchanged = ready && preview?.title === target.currentTitle;
  const failed = job?.state === 'failed' || job?.state === 'cancelled' || (!job && !!error);
  const warning = staleError
    ? explain(error)
    : state === 'configuration'
      ? '标题设置已变更'
      : state === 'write'
        ? '上次写入待核对'
        : !rows.length
          ? '工作区关联已变更'
          : '会话或提交有变化';
  const progress = job || active;
  const apply = busy ? '应用中…' : unchanged ? (session?.enabled ? '确认' : '开启按需更新') : '应用并按需更新';
  return (
    <Dialog
      id="session-title-preview"
      title="会话标题预览"
      compact
      width={380}
      height={620}
      onClose={onClose}
      footer={
        <Row end>
          <Button disabled={busy} onPress={onClose}>
            取消
          </Button>
          <Button
            id="session-confirm-title"
            variant="primary"
            disabled={!ready || busy}
            onPress={() => {
              if (ready && preview && !busy) onApply(preview.id);
            }}
          >
            {apply}
          </Button>
        </Row>
      }
    >
      <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ padding: 16, gap: 12, minWidth: 0 }}>
        {!unchanged ? (
          <View style={{ gap: 4, paddingBottom: 12, borderBottomWidth: 1, borderColor: c.border }}>
            <Label muted>当前标题</Label>
            <Label lines={2}>{target.currentTitle || '未命名'}</Label>
          </View>
        ) : null}
        <View style={{ gap: 5 }}>
          <Label muted>{unchanged ? '与当前标题一致' : '建议标题'}</Label>
          {ready ? (
            <Label large>{preview?.title}</Label>
          ) : expired ? (
            <Row>
              <Label warning>{warning}</Label>
              {rows.length ? (
                <Button
                  id="session-refresh-preview"
                  icon="RefreshCw"
                  onPress={() => {
                    setEvidence(false);
                    onRefresh();
                  }}
                >
                  刷新预览
                </Button>
              ) : null}
            </Row>
          ) : failed ? (
            <Row>
              <Label warning>{job?.state === 'cancelled' ? '生成已取消' : explain(job?.error || error)}</Label>
              <Button
                onPress={() => {
                  setEvidence(false);
                  onRefresh();
                }}
              >
                重试
              </Button>
            </Row>
          ) : (
            <Row>
              <ActivityIndicator color={c.accent} />
              <Label>{progress ? sessionJobProgress(progress).label : '读取会话关联'}</Label>
            </Row>
          )}
        </View>
        {rows.some((row) => row.analysis.retired?.snapshotOnly && row.analysis.material.priorDeployment) ? (
          <Label muted>上线标记沿用上次核对结果</Label>
        ) : null}
        {target.hasUncommittedChanges ? <Label muted>✎ 有未提交改动</Label> : null}
        {error && !expired && !failed ? <Label warning>{explain(error)}</Label> : null}
        <Row>
          <Label muted>{rows.length} 个关联工作区</Label>
          <Button
            variant="link"
            icon={evidence ? 'ChevronDown' : 'ChevronRight'}
            onPress={() => setEvidence(!evidence)}
          >
            查看依据
          </Button>
        </Row>
        {evidence ? (
          <PreviewEvidence
            rows={rows}
            target={target}
            organizer={organizer}
            active={active}
            runId={preview?.runId || job?.model?.runId}
          />
        ) : null}
      </ScrollView>
    </Dialog>
  );
}

function PreviewEvidence({
  rows,
  target,
  organizer,
  active,
  runId,
}: Pick<Props, 'rows' | 'target' | 'organizer' | 'active'> & { runId?: string }) {
  const c = useColors(),
    [run, setRun] = useState<OrganizerRun | null>(),
    [error, setError] = useState('');
  const { call, mutate } = organizer;
  useEffect(() => {
    let current = true;
    setRun(undefined);
    setError('');
    if (!runId) return;
    void call<OrganizerRun | null>({ action: 'run', runId })
      .then((result) => {
        if (current) setRun(result);
      })
      .catch((e) => {
        if (current) setError(e.message);
      });
    return () => {
      current = false;
    };
  }, [runId, call]);
  return (
    <View style={{ gap: 10, borderTopWidth: 1, borderTopColor: c.border, paddingTop: 10 }}>
      {rows.map(({ analysis: w }) => (
        <View key={w.key} style={{ gap: 3 }}>
          <Label strong>{w.digest?.title || w.material.name}</Label>
          <Label muted>
            {w.material.evidence.filter((e) => e.kind === 'commit').length} 个自身提交 ·{' '}
            {w.retired?.snapshotOnly ? '仅存历史' : w.digest?.partial ? '部分覆盖' : '材料已读取'}
          </Label>
          {w.digest?.brief ? <Label>{w.digest.brief}</Label> : null}
        </View>
      ))}
      <Row>
        <Label muted>{target.session?.preview?.conversationComplete ? '会话历史已覆盖' : '会话历史部分覆盖'}</Label>
        <Button
          variant="link"
          disabled={!!active}
          onPress={() =>
            void mutate<OrganizerJob>({ action: 'session.history', targetId: target.id }).catch((e) =>
              setError(e.message),
            )
          }
        >
          补充历史
        </Button>
      </Row>
      {error ? <Label warning>{explain(error)}</Label> : null}
      {run ? (
        <>
          <Label muted>
            {run.model} · {((run.elapsedMs || 0) / 1000).toFixed(1)} 秒
          </Label>
          {(
            [
              ['实际输入', run.input],
              ['来源映射', JSON.stringify(run.references || {}, null, 2)],
              ['模型输出', run.output],
              ['提示词', run.prompt],
            ] as const
          ).map(([label, text]) => (
            <Section key={label} title={label} collapsible initiallyOpen={false}>
              <Text selectable style={{ fontSize: 11, lineHeight: 17, color: c.foregroundMuted }}>
                {text}
              </Text>
            </Section>
          ))}
        </>
      ) : null}
    </View>
  );
}
