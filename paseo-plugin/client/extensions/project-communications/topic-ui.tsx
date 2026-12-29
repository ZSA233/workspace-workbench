import {ImageLightbox} from '../../components/image-lightbox';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { Icon, ScrollView, useToast } from '../../native-components';
import type { TopicsClient } from '../../use-topics';
import { isPaseoConnectionError } from '../../paseo-connection-errors';
import type { ArchiveAsset, ArchiveMessage } from '../../../shared/extensions/project-communications/topics';
import type { RequirementDetail, RequirementOriginal } from '../../../shared/extensions/project-communications/requirements';
import { RequirementFile, requirementFileName } from './requirement-file';
import { requirementRef } from '../../../shared/extensions/project-communications/requirements';
import type { IssueSummary } from '../../../shared/extensions/project-communications/issues';
import { assetIsImage, assetIsVideo, assetIsMessageAttachment, messageText, senderName, topicTime, recordAttention, type RecordAttention } from '../../../shared/extensions/project-communications/topics';
import { Button, Dialog, Label, tint, useColors, useTouch } from './ui';
import { MAX_VIDEO_BYTES, selectableArchiveArtifact } from '../../../shared/artifact-limits.ts';
import {TopicVideoPlayer,TopicVideoFrames,TopicVideoFile} from '../../topic-video';
import {videoTime,inlineVideo,videoFileSize,type TopicVideoPreview} from '../../../shared/topic-video';
import { pendingTopicAssets, TOPIC_ASSET_REFRESH_MS } from '../../topic-asset-state';
import {messageContent,messagePartKeys,partKeys,flattenForwarded} from '../../../shared/extensions/project-communications/message-parts';
import {MessagePartContent} from './message-part-content';
import { workbenchTones } from '../../theme';
import { RecordMenu } from './record-menu';

import { topicTypography } from './topic-typography';
export { topicTypography };

// The same breakpoint applies to every row, including virtualized rows.
export const CompactRecords = createContext(false);

export function TopicRowStatus({ label, attention }: { label: string; attention: RecordAttention }) {
  const c = useColors(), color = /待测试/.test(label) ? '#a17bdf' : /待处理|待上线/.test(label) ? c.statusWarning
    : attention === 'settled' ? c.statusSuccess : attention === 'active' ? c.accent : c.foregroundMuted;
  return <Text numberOfLines={1} {...(Platform.OS === 'web' ? { title: label } : {})} style={[topicTypography.metadata, {
    color, backgroundColor: tint(color, '14'), borderRadius: 4, maxWidth: 86, paddingHorizontal: 5, paddingVertical: 1,
  }]}>{label}</Text>;
}

export function TopicIcon({ icon, label, onPress, disabled = false, active = false, busy = false, id, compact = false }: {
  icon: string; label: string; onPress: () => void; disabled?: boolean; active?: boolean; busy?: boolean; id?: string; compact?: boolean;
}) {
  const c = useColors(), touch = useTouch(), toast = useToast();
  return <Pressable testID={id} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, selected: active, busy }}
    {...(Platform.OS === 'web' ? { title: label } : {})} disabled={disabled} onPress={onPress} onLongPress={() => toast.show(label)}
    style={({ hovered }: any) => ({ width: touch ? 44 : compact ? 22 : 32, height: touch ? 44 : compact ? 22 : 32, alignItems: 'center', justifyContent: 'center', borderRadius: 5, opacity: disabled ? 0.4 : 1, backgroundColor: active ? tint(c.accent) : hovered ? c.surface2 : undefined })}>
    {busy ? <ActivityIndicator size="small" color={c.accent} /> : <Icon name={icon} size={compact ? 13 : 17} color={active ? c.accent : c.foregroundMuted} />}
  </Pressable>;
}
export function Check({ checked, mixed=false, onPress, label, disabled = false, id, caption }: { checked: boolean; mixed?:boolean; onPress: () => void; label: string; disabled?: boolean; id?: string; caption?: string }) {
  const c = useColors(), touch = useTouch();
  return <Pressable testID={id} accessibilityRole="checkbox" accessibilityLabel={label} aria-checked={mixed?'mixed':checked} accessibilityState={{ checked:mixed?'mixed':checked, disabled }}
    disabled={disabled} onPress={onPress} style={{ minWidth: touch ? 44 : 32, minHeight: touch ? 44 : 32, flexDirection:'row', gap: 7, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.45 : 1 }}>
    <View style={{ width: 17, height: 17, borderRadius: 4, borderWidth: 1, borderColor: checked||mixed ? c.accent : c.foregroundMuted, alignItems: 'center', justifyContent: 'center', backgroundColor: checked||mixed ? c.accent : undefined }}>
      {checked||mixed ? <Icon name={mixed?'Minus':'Check'} size={14} color={c.accentForeground} /> : null}
    </View>
    {caption ? <Text style={{fontSize:12,color:c.foreground}}>{caption}</Text> : null}
  </Pressable>;
}

export function TopicRecord({ id, selectId, expandId, detailId, title, metadata, updatedAt, status, selected, expanded,
  disabled, loading, attentionOverride, onSelect, onExpand, onSend, onStatus, statusAction, onDetails, onReload, reloadLabel, extra, warning, recordLabel, children }: {
  id: string; selectId: string; expandId: string; detailId: string; title: string; metadata: string; updatedAt: number;
  status: string; selected: boolean; expanded: boolean;
  attentionOverride?: RecordAttention; disabled: boolean; loading?: boolean; onSelect(): void; onExpand(): void; onReload?(): void; reloadLabel?:string;
  onSend(): void; onStatus?(): void; statusAction?: string; onDetails?(): void;
  extra?: ReactNode; warning?: string; recordLabel: string; children: ReactNode;
}) {
  const c = useColors(), changed = Boolean(onReload), updated = updatedAt > 0 ? topicTime(updatedAt) : '';
  const compact = useContext(CompactRecords);
  const attention = attentionOverride || recordAttention(status), settled = attention === 'settled';
  const touch = useTouch();
  const tones = workbenchTones(c);
  const actions = [
    { label: expanded ? '收起' : '展开', icon: expanded ? 'ChevronUp' : 'ChevronDown', run: onExpand },
    ...(onDetails ? [{ label: '完整详情', icon: 'FileText', run: onDetails }] : []),
    { label: selected ? '取消选择' : '选择材料', icon: selected ? 'Minus' : 'Check', run: onSelect, disabled: disabled || loading },
    ...(onStatus ? [{ label: statusAction || '修改状态', icon: 'ListChecks', run: onStatus, disabled }] : []),
    { label: '发送到会话', icon: 'Send', run: onSend, disabled: disabled || loading },
  ];
  const badge = status || onStatus ? <TopicRowStatus label={status || '查看状态'} attention={attention} /> : null;
  const source = [metadata, updated].filter(Boolean).join(' · ');
  const state = onStatus ? (
    <Pressable testID={id + '-status'} accessibilityRole="button"
      accessibilityLabel={recordLabel + '状态 ' + status + '，' + (statusAction || '修改状态')}
      disabled={disabled} onPress={onStatus}
      style={{ flexDirection: 'row', alignItems: 'center', minHeight: touch ? 44 : 32 }}>
      {badge}<Icon name="ChevronDown" size={12} color={c.foregroundMuted} />
    </Pressable>
  ) : badge;
  return <View testID={id} style={{ borderBottomWidth: 1, borderBottomColor: tones.line }}>
    <RecordMenu title={title} actions={actions}>{openMenu =>
      <View style={{ flexDirection: 'row', paddingHorizontal: touch ? 4 : 9, paddingVertical: 5, gap: touch ? 2 : 6,
        alignItems: 'center', backgroundColor: selected ? tones.selected : expanded ? tones.hover : undefined }}>
        <Check id={selectId} checked={selected} disabled={disabled || loading} label={'选择' + recordLabel + ' ' + title} onPress={onSelect} />
        <Pressable testID={expandId} accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ expanded }}
          aria-expanded={expanded} onPress={onExpand} onLongPress={openMenu}
          {...(Platform.OS === 'web' ? { title: [title, source].filter(Boolean).join('\n') } : {})}
          style={({ hovered, pressed, focused }: any) => ({
            flex: 1, minWidth: 0, paddingVertical: 4, gap: 3, borderRadius: 4,
            backgroundColor: hovered || pressed || focused ? tones.hover : undefined,
          })}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
            <Text numberOfLines={2} style={[topicTypography.title, {
              flex: 1, minWidth: 0, color: settled ? c.foregroundMuted : c.foreground, fontWeight: settled ? '400' : '600',
              ...(Platform.OS === 'web' ? { textWrap: 'balance' } : {}),
            }]}>{title}</Text>
            <Icon name={expanded ? 'ChevronDown' : 'ChevronRight'} size={15} color={expanded ? tones.blue : c.foregroundMuted}/>
          </View>
          <Text numberOfLines={compact ? 2 : 1} style={[topicTypography.metadata, {
            color: c.foregroundMuted, ...(Platform.OS === 'web' && compact ? { textWrap: 'balance' } : {}),
          }]}>{source}</Text>
        </Pressable>
        {extra}
        <View style={{ flexDirection: compact ? 'column-reverse' : 'row', alignItems: compact ? 'flex-end' : 'center', gap: compact ? 1 : 6 }}>
          <View style={{ alignItems: 'flex-end', gap: 2 }}>
            {state}
            {changed && <Text style={[topicTypography.metadata, { color: settled ? c.foregroundMuted : tones.warn }]}>有更新</Text>}
          </View>
          <View style={{ flexDirection:'row', alignItems:'center', gap:2 }}>
            {onReload && <TopicIcon compact icon="RefreshCw" label={reloadLabel || '重新读取并清除此' + recordLabel + '选择'} disabled={disabled} onPress={onReload} />}
            {loading && <ActivityIndicator size="small"/>}
            <TopicIcon icon="Ellipsis" id={id + '-more'} label={recordLabel + '更多操作'} onPress={openMenu} />
          </View>
        </View>
      </View>
    }</RecordMenu>
    {warning ? <View style={{ paddingLeft: 37, paddingRight: 12, paddingVertical: 4 }}><Label warning>{warning}</Label></View> : null}
    {expanded && children ? <View testID={detailId} style={{ paddingLeft: 24, paddingRight: 12, paddingVertical: 7, backgroundColor: tint(c.foregroundMuted, '05') }}>
      <View testID="topic-detail-content" style={{ borderLeftWidth: 2, borderColor: selected ? tones.blue : tones.line, paddingLeft: 10, gap: 7 }}>{children}</View>
    </View> : null}
  </View>;
}

export function TopicAssetGrid({ children, inset = true }: { children: ReactNode; inset?: boolean }) {
  return <View style={{ paddingLeft: inset ? 37 : 0, flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>{children}</View>;
}

export function TopicMaterial({ id, selectId, label, selected, mixed, disabled, onSelect, header, actions, assets, children }: {
  id?: string; selectId?: string; label: string; selected: boolean; mixed?:boolean; disabled?: boolean; onSelect(): void;
  header: ReactNode; actions?: ReactNode; assets?: ReactNode; children?: ReactNode;
}) {
  const c = useColors();
  return <View testID={id} style={{ paddingVertical: 8, gap: 8, borderBottomWidth: 1, borderBottomColor: c.border }}>
    <View style={{ flexDirection: 'row', gap: 5, alignItems: 'flex-start' }}>
      <Check id={selectId} checked={selected} mixed={mixed} disabled={disabled} label={label} onPress={onSelect} />
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>{header}{children}</View>
      {actions}
    </View>
    {assets ? <TopicAssetGrid>{assets}</TopicAssetGrid> : null}
  </View>;
}
export function MediaCount({ icon, count, label }: { icon: string; count?: number; label: string }) {
  const c = useColors();
  return <View accessibilityLabel={label + (count === undefined ? '' : ' ' + count)} {...(Platform.OS === 'web' ? { title: label } : {})}
    style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}><Icon name={icon} size={14} color={c.foregroundMuted} />
    {count === undefined ? null : <Text style={{ color: c.foregroundMuted, fontSize: 12, fontVariant: ['tabular-nums'] }}>{count}</Text>}
  </View>;
}
export function incompleteDingTalkResponse(error: string) {
  return /DWS 响应格式无效或不完整|钉钉操作未完成，命令异常退出/.test(error);
}
export function topicError(error: string) {
  if (incompleteDingTalkResponse(error))
    return '钉钉数据服务未返回完整结果。读取可重试，已提交的操作请先核对回执。';
  const messages: Record<string, string> = {
    project_access_conflict:'表格权限已更新，请刷新权限后再保存业务配置。',
    project_access_changed:'权限或表格版本已变化，请刷新后核对。',
    project_access_upgrade_required:'请先升级 Communications 再保存表格配置，已有授权将保留。',
    issue_write_not_authorized:'没有修改缺陷的权限，请在 TAPD 原站查看。',
    issue_version_conflict:'缺陷状态已变化，请重新查询流转后确认。',
    issue_transition_rejected:'TAPD 拒绝了这次流转，请检查权限和必填项。',
    issue_transition_readback:'TAPD 当前状态与提交目标不一致，请核对原回执。',
    invalid_issue_required_fields:'请按最新流转选项填写必填项。',
    invalid_issue_transition:'该流转当前不可用，请重新查询。',
    resource_record_conflict:'原表内容已变化，请刷新后重新确认。',
    project_schema_conflict:'原表字段已变化，请核对需求表设置。',
    resource_status_busy:'正在等待其他状态请求，请稍后再试。',
    resource_wait_expired:'等待已中断，请核对原回执，不要重复提交。',
    invalid_capability_status:'所选状态已不可用，请刷新原表。',
    invalid_requirement_status:'所选状态不在当前表的可用范围内。',
    capability_operation_missing:'尚未取得原操作回执，请稍后核对。',
    capability_operation_conflict:'原操作存在冲突，请先核对原回执。',
    request_identity_conflict:'请求标识与原操作不一致，请先核对原回执。',
    issue_transition_fields_required:'请填写状态变更所需字段。',
    requirement_description_required:'请填写需求说明。',
    requirement_operation_missing:'原回执暂不可用，请保留原请求并稍后核对。',
    requirement_context_denied:'该条关联材料已经失效，请重新查看需求。',
    requirement_table_unavailable:'无法读取多维表，请检查链接与账号权限。',
    requirement_link_invalid:'请粘贴钉钉多维表的完整链接。',
    notification_card_pending:'短回复已被接收，卡片尚未确认。请先查群消息，不要重发。',
    notification_preview_conflict:'需求、引用或通知成员已变更，请重新打开并核对。',
    notification_members_unavailable:'无法核对群成员或「通知成员」列，请检查群授权与表结构。',
    notice_subscription_syncing:'正在同步订阅名单，请稍后重新核对。',
    requirement_notification_denied:'当前群未获所选全部资源的查看及通知授权。',
    requirement_notice_check_failed:'发送前未能核对授权，未发送。请重新预览。',
    requirement_notice_too_long:'汇总与补充合计超过 12000 字节，请缩短内容。',
    requirement_preview_changed:'汇总已变化或过期，请重新生成预览。',
    requirement_edit_conflict:'需求内容已更新，请重新打开后再编辑。',
    issue_transition_changed:'缺陷状态或权限已变化，请刷新后核对。',
    issue_transition_incomplete:'TAPD 未返回完整的状态或版本，请重新查询。',
    requirement_operation_invalid:'原回执与所选需求不一致，请核对原表，勿重复提交。',
    issue_transition_timeout:'TAPD 查询超时，请稍后重试。',
    requirement_status_readback_unavailable: '原操作已确认，但未能读回原表。请核对来源或权限。',
    requirement_source_changed: '需求表、账号或配置已变化，请重新选择需求表或材料',
    requirement_copy_invalid: '需求材料副本与来源不符，请重新选材',
    requirement_snapshot_expired: '勾选时的需求版本已不可用，请刷新并重新选择',
    capability_attachment_unavailable: '需求附件暂不可用，请检查原表或在详情中取消勾选该附件',
    artifact_integrity_failed: '附件与勾选时的版本不符，请核对后重新选择',
    requirement_material_unavailable: '需求原文未完整读取，请核对档案服务字段配置',
    requirement_update_not_dispatched: '未提交，请在本次结果核对后手动选择是否更新',
    requirement_notes_readonly:'请在原表编辑这条需求的富文本补充。',
    requirement_status_changed: '原操作已确认，原表当前状态与本次不同，请核对原记录',
    capability_authorization_revoked: '写入前校验未通过，请刷新需求并核对表格权限。',
    requirement_preflight_busy: '钉钉请求排队或限流，请稍后刷新需求再试。',
    requirement_preflight_timeout: '核对需求时超时，请稍后刷新再试。',
    requirement_preflight_interrupted: '需求校验已中断，请刷新后再试。',
    requirement_binding_check_failed: '无法核对需求表绑定，请稍后刷新或检查需求设置。',
    project_table_read_failed: '无法读取需求表字段，请检查原表权限和服务连接。',
    project_record_read_failed: '无法读取原需求，请刷新并核对记录权限。',
    project_table_write_forbidden: '需求表只读，请核对表格写入权限。',
    project_field_write_forbidden: '需求表字段不可写，请核对字段配置和权限。',
    project_status_conflict: '原表的状态选项已变化，请核对需求表设置。',
    capability_account_revoked: '钉钉账号授权不可用，请在档案服务核对授权',
    capability_mapping_unavailable: '请在需求设置中重新核对说明和状态字段',
    capability_binding_disabled: '需求表配置已停用', capability_binding_missing: '需求表配置已不存在',
    requirement_write_blocked: '本次未提交。请等待前一笔操作完成或核对其回执后再更新。',
    capability_record_missing: '需求记录已不可读取', capability_receipt_pending: '原操作结果待核对，请勿重复提交',
    capability_revision_conflict: '需求表配置有更新，请刷新并重新选择',
    capability_pagination_invalid: '服务分页结果无效，请刷新后重试',
    service_http_403: '没有读取权限，请检查档案服务授权',
    topic_material_reference_invalid:'所选材料副本不可读取，请重新打开该材料',
    topic_material_copy_missing:'所选附件副本缺失，请重新加载该附件',
    topic_asset_version_changed: '原件有更新，请重新选材', topic_asset_not_ready: '附件尚未就绪',
    topic_media_display_unavailable: '材料已发送，附件显示暂不可用；请查回执重试显示',
    topic_target_unavailable: '请选择目标会话', topic_target_changed: '目标会话已变化', topic_targets_incomplete: '会话列表未完整加载，请重试',
    topic_models_unavailable: '模型列表暂不可用', topic_model_unavailable: '所选模型暂不可用，请重新选择', topic_session_ambiguous: '新会话状态待核对，请勿重复发送',
    topic_material_scope_changed: '连接已变化，请重新预览', project_connection_changed: '连接已变化',
    project_connection_not_ready: '正在读取项目连接，请稍后重试',
    issue_selection_changed: '缺陷有更新，请重新选材', issue_outside_todo: '缺陷已移出我的待办，请重新选材',
    issue_material_unavailable: '该缺陷材料暂不可用', issue_login_required: '请在档案服务重新授权 TAPD',
    issue_project_not_authorized: 'TAPD 项目授权已变化，请重新选材', issue_record_missing: '缺陷已不可读取，请重新选材',
    issue_query_too_long: '搜索文字过长',
    agent_revision_conflict: '配置有更新，请刷新', settings_revision_conflict: '配置有更新，请刷新',
    topic_material_limit: '会话每次最多选 20 项、100 条原文和 20 个附件', topic_material_bytes_limit: '附件合计超过 24 MB',
    service_response_too_large: '附件超过当前读取上限', topic_material_text_limit: '原文过长，请分次带入',
    artifact_size_exceeded: '附件超过大小上限', artifact_type_not_allowed: '附件格式暂不支持交接',
    topic_video_inline_unavailable: '可查看视频画面，原视频按文件交接',
    topic_material_empty: '请选择原文或附件', topic_outside_project_scope: '话题不在关注范围',
    topic_message_outside_scope: '原文来源不符', topic_context_outside_scope: '上下文不在本话题范围',
    topic_message_not_associated: '原文已移出话题', extension_disabled: '话题未启用',
    service_unavailable: 'AI 助手暂不可用', unauthorized: '服务授权已失效',
    workspace_session_missing: '目标会话暂不可用',
    topic_effort_unavailable:'此模型的推理强度已变化，请重新选择',topic_permission_unavailable:'此权限预设已变化，请重新选择',
    topic_video_tools_unavailable:'此主机缺少 FFmpeg，暂时无法提取视频画面',topic_video_decode_failed:'视频画面暂时无法读取，可重试或更换视频',
    topic_video_decode_timeout:'视频处理超时，请重试',topic_video_frame_too_large:'视频画面过大，暂时无法处理',
    topic_video_frame_limit:'视频画面较多，请分次发送',topic_video_busy:'正在处理其他视频，请稍后重试',
  };
  const known = Object.entries(messages).find(([key]) => error.includes(key));
  return known?.[1] || (isPaseoConnectionError(error) ? '连接暂不可用' : error.includes('API Token') ? '请配置服务连接' : error.includes('不可达') ? 'AI 助手暂不可达' : error);
}
export function TopicStatus({ error, state, onDetails, idleLabel='就绪', id = 'topics-status' }: { error?: string; idleLabel?:string; state?: string; onDetails: () => void; id?: string }) {
  const c = useColors();
  const passive = isPaseoConnectionError(error) && state !== '回执待确认';
  const label = passive ? '连接暂不可用，正在后台恢复' : error ? topicError(error) : state || '';
  const color = error && !passive ? c.statusWarning : c.foregroundMuted;
  return <Pressable testID={id} accessibilityRole={passive || !label ? 'text' : 'button'} accessibilityLabel={label || idleLabel}
    disabled={passive || !label} onPress={passive || !label ? undefined : onDetails}
    {...(Platform.OS === 'web' ? { title: passive ? label : error || state || idleLabel } : {})}
    style={{ height: 27, minHeight: 27, maxHeight: 27, flexShrink: 0, minWidth: 0, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 6, borderTopWidth: 1, borderTopColor: c.border }}>
    <Icon name={error && !passive ? 'CircleAlert' : state === '已交接'||(!label&&idleLabel==='已连接') ? 'CircleCheck' : 'Circle'} size={12} color={color} />
    <Text numberOfLines={1} style={{ flex: 1, color, fontSize: 11 }}>{label||idleLabel}</Text>
  </Pressable>;
}
type TopicAssetSource = { topicId: string; message: ArchiveMessage; contextOf?: string; issue?: undefined; requirement?: undefined }
  | { issue: Pick<IssueSummary, 'id' | 'version'>; topicId?: undefined; message?: undefined; contextOf?: undefined; requirement?: undefined }
  | { requirement: RequirementDetail; issue?: undefined; topicId?: undefined; message?: undefined; contextOf?: undefined };

type Observer = new (callback: (entries: { isIntersecting: boolean }[]) => void, options: {rootMargin: string}) =>
  { observe(node: unknown): void; disconnect(): void };
const ViewportObserver = Platform.OS === 'web' ? (globalThis as {IntersectionObserver?: Observer}).IntersectionObserver : undefined;

function useMediaVisibility() {
  const ref = useRef<View>(null);
  const [visible, setVisible] = useState(!ViewportObserver);
  useEffect(() => {
    if (!ViewportObserver || !ref.current) return;
    const observer = new ViewportObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        setVisible(true);
      }
    }, {rootMargin: '160px'});
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return {ref, visible};
}
export function TopicAsset({ client, topicId, message, issue, requirement, asset, contextOf, checked, onToggle, disabled, small = false, removable = false, tileWidth = 132, onInspect }: TopicAssetSource & {
  client: TopicsClient; asset: ArchiveAsset; checked: boolean; onToggle: () => void; disabled?: boolean; small?: boolean; removable?: boolean; tileWidth?: number; onInspect?():void;
}) {
  const c = useColors(), [open, setOpen] = useState(false), [imageFailed, setImageFailed] = useState(false);
  const imageHint = assetIsImage(asset), videoHint = assetIsVideo(asset);
  const canSelect = selectableArchiveArtifact(asset.mimeType || '', asset.size);
  const {ref, visible} = useMediaVisibility();
  const ready = (visible || open) && client.active && asset.state === 'ready' && canSelect;
  const materialId=asset.materialId||message?.materialId;
  const source = requirement ? [('messageKey' in asset && asset.messageKey ? undefined : requirement.tableMaterialId) ?? requirement.materialId] : issue ? [issue.id, issue.version] : [topicId, message.id, materialId || message.version];
  const read = <T,>(part: 'original' | 'video-preview') => requirement
    ? client.call<T>({ action: 'requirements.asset', ...requirementRef(requirement), materialId: requirement.materialId, body: false, assets: [], assetId: asset.id, part })
    : issue
    ? client.call<T>({ action: 'issues.asset', issueId: issue.id, version: issue.version, attachmentId: asset.id, part })
    : client.call<T>({ action: 'asset', topicId, messageId: message.id, assetId: asset.id, ...(materialId?{materialId}:{}), contextOf, part });
  const frames = useQuery({
    queryKey: [issue ? 'archive-issue-video' : 'archive-video', client.scopeKey, ...source, asset.id],
    queryFn: () => read<TopicVideoPreview>('video-preview'), enabled: ready && videoHint,
    retry: false, staleTime: Infinity, gcTime: 60000, refetchOnWindowFocus: false,
  });
  const playable = inlineVideo(asset.size ?? frames.data?.size);
  // Probe small unlabelled table originals only in a visible detail. Large
  // or named files wait for an explicit open. Selection never loads bytes.
  const probe = !!requirement && asset.mimeType === 'application/octet-stream' &&
    asset.size !== undefined && asset.size <= 1024 * 1024 && !/\.[a-z0-9]+$/i.test(asset.name);
  const data = useQuery({
    queryKey: [issue ? 'archive-issue-image' : 'archive-image', client.scopeKey, ...source, asset.id],
    queryFn: () => read<RequirementOriginal | { mimeType: string; base64: string }>('original'),
    enabled: ready && (videoHint ? open && playable : imageHint || probe || open),
    retry: (count,err)=>!!requirement && count===0 && incompleteDingTalkResponse(err.message), staleTime: Infinity, gcTime: 60000, refetchOnWindowFocus: false,
  });
  const original = data.data && 'preview' in data.data ? data.data : undefined;
  const preview = original?.preview;
  const image = preview ? preview === 'image' : imageHint;
  const video = preview ? preview === 'video' : videoHint;
  const name = requirementFileName(asset.name, original);
  const uri = data.data ? 'data:' + data.data.mimeType + ';base64,' + data.data.base64 : undefined;
  const poster = frames.data?.frames[0], thumbnail = image ? imageFailed ? undefined : uri : poster ? 'data:' + poster.mimeType + ';base64,' + poster.base64 : undefined;
  const width = small ? 54 : tileWidth, height = small ? 42 : Math.round(tileWidth * 0.64);
  const error = data.error || frames.error;
  const state = asset.state !== 'ready' ? asset.state === 'pending' ? '等待原件' : '原件不可用'
    : !canSelect ? video && asset.size !== undefined && asset.size > MAX_VIDEO_BYTES ? '视频超过 24 MiB' : '附件超过当前交接大小上限'
      : video ? '可选择并发送原视频' : requirement && error ? '附件读取失败' : imageFailed || error ? '预览不可用，仍可发送原件' : name;
  const shortFile = preview === 'file' || imageFailed || !canSelect || asset.state !== 'ready' ||
    preview === 'text' && (original?.textPreview?.length ?? 0) < 240;
  const videoInfo = [asset.name, videoFileSize(asset.size ?? frames.data?.size)].filter(Boolean).join(' · ');
  return <View ref={ref} style={{ position: 'relative', width, gap: 3 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={'查看 ' + name} {...(Platform.OS === 'web' ? { title: video ? videoInfo + ' · ' + state : state } : {})}
      onPress={image && !imageFailed && !error && canSelect && asset.state === 'ready' && onInspect ? onInspect : () => setOpen(true)}
      style={{ width, height, alignItems: 'center', justifyContent: 'center', gap: 3, borderWidth: 1, borderColor: checked ? c.accent : c.border, borderRadius: 5, overflow: 'hidden', backgroundColor: c.surface2 }}>
      {thumbnail ? <Image source={{ uri: thumbnail }} accessibilityLabel={name} onError={() => setImageFailed(true)} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
        : data.isFetching || frames.isFetching ? <ActivityIndicator size="small" color={c.foregroundMuted} />
          : <Icon name={asset.state === 'pending' ? 'Clock' : video ? 'Video' : image ? 'Image' : 'FileText'} size={small ? 17 : 24} color={asset.state === 'ready' ? c.foregroundMuted : c.statusWarning} />}
      {video && thumbnail ? <View style={{ position: 'absolute', padding: 5, borderRadius: 20, backgroundColor: '#0009' }}><Icon name="Play" size={small ? 16 : 24} color="#fff" /></View> : null}
      {video && frames.data?.duration && !small ? <Text style={{ position: 'absolute', right: 4, bottom: 3, color: '#fff', backgroundColor: '#0009', fontSize: 10, borderRadius: 3, paddingHorizontal: 3 }}>{videoTime(frames.data.duration)}</Text> : null}
      {!small && !thumbnail && !video ? <Text numberOfLines={1} style={[topicTypography.metadata, { color: c.foregroundMuted, paddingHorizontal: 4 }]}>{state}</Text> : null}
      {!small && video && !thumbnail && !frames.isFetching ? <View style={{ alignItems: 'center', gap: 2, paddingHorizontal: 6 }}>
        <Text numberOfLines={1} style={[topicTypography.metadata, { color: c.foreground }]}>{asset.name}</Text>
        <Text numberOfLines={1} style={[topicTypography.metadata, { color: c.foregroundMuted }]}>{state}</Text>
      </View> : null}
    </Pressable>
    {!small && requirement && error && !data.isFetching && !frames.isFetching ? (
      <Button variant="link" onPress={()=>{if(data.error)void data.refetch();if(frames.error)void frames.refetch()}}>重试读取附件</Button>
    ) : null}
    {video && !small ? <Text numberOfLines={2} style={[topicTypography.metadata, { color: c.foregroundMuted }]}>{videoInfo}</Text> : null}
    <View style={{ position: 'absolute', top: small ? -8 : 0, right: small ? -8 : undefined, left: small ? undefined : 0, backgroundColor: tint(c.surface1, 'cc'), borderRadius: 4 }}>
      {removable ? <TopicIcon compact icon="X" label={'移除 ' + asset.name} onPress={onToggle} disabled={disabled} />
        : <Check checked={checked} label={'选择 ' + name} onPress={onToggle} disabled={disabled || asset.state !== 'ready' || !canSelect} />}
    </View>
    {Platform.OS==='web'&&open&&image&&uri&&!imageFailed&&!error?
      <ImageLightbox id="topics-asset-preview" title={name||'图片'} name={name||'图片'} alt={asset.name}
        uri={uri} onClose={()=>setOpen(false)} onError={()=>setImageFailed(true)}
        action={!disabled&&canSelect&&asset.state==='ready'?{
          label:checked?'取消选择':'选择附件',run:()=>{onToggle();setOpen(false);}
        }:undefined}/>
    :<Dialog open={open} id="topics-asset-preview" title={name || '附件'} onClose={() => setOpen(false)}
      width={shortFile ? 500 : 800} height={shortFile ? 330 : 700}
      footer={!disabled ? <Button variant="primary" disabled={asset.state !== 'ready' || !canSelect} onPress={() => { onToggle(); setOpen(false); }}>
        {checked ? '取消选择' : video ? '选择原视频' : '选择附件'}
      </Button> : undefined}>
      <ScrollView contentContainerStyle={{ flexGrow: 1, padding: 16, gap: 12 }}>
        {video ? uri ? <TopicVideoPlayer uri={uri} poster={thumbnail} />
          : data.isFetching ? <ActivityIndicator /> : <TopicVideoFile name={asset.name} size={asset.size ?? frames.data?.size} message={state} />
          : image && uri && !imageFailed ? <Image source={{ uri }} accessibilityLabel={asset.name} onError={() => setImageFailed(true)} style={{ minHeight: 320, flex: 1, width: '100%' }} resizeMode="contain" />
            : data.isFetching ? <ActivityIndicator /> : requirement || original ?
              <RequirementFile source={requirement?.source} name={name} data={original}
                message={asset.state !== 'ready' || !canSelect ? state : imageFailed ? '图片无法显示，请保存原件或查看原表。' : undefined} />
              : <Label>{state}</Label>}
        {image && uri && !imageFailed && onInspect ? <Button onPress={() => { setOpen(false); onInspect(); }}>放大查看</Button> : null}
        {video && frames.data ? <TopicVideoFrames video={frames.data} /> : null}
        {error ? <><Label warning>{topicError(error.message)}</Label><Button onPress={() => { if (data.error) void data.refetch(); if (frames.error) void frames.refetch(); }}>重试预览</Button></> : null}
      </ScrollView>
    </Dialog>}
  </View>;
}

export function OriginalMessage({ client, topicId, message, contextOf, selected, selectedParts, selectedAssets, onMessage, onAsset, onContext, disabled, mediaWidth = 132 }: {
  client: TopicsClient; topicId: string; message: ArchiveMessage; contextOf?: string; selected: boolean; selectedParts?:string[]; selectedAssets: string[]; onMessage: (part?:string) => void; onAsset: (asset: ArchiveAsset) => void; onContext?: () => void; disabled?: boolean; mediaWidth?: number;
}) {
  const c = useColors(), content=messageContent(message),text = content.body;
  const chosen=selected?selectedParts||messagePartKeys(message):[],nested=new Set(flattenForwarded(content.forwarded).flatMap(part=>part.assetIds));
  const attachments=message.assets.filter(asset=>!nested.has(asset.id)&&!content.quote?.assetIds.includes(asset.id)&&(assetIsMessageAttachment(asset)||selectedAssets.includes(asset.id)));
  const allChosen=selected&&messagePartKeys(message).every(key=>chosen.includes(key));
  const renderAsset=(id:string,width?:number)=>{const asset=message.assets.find(item=>item.id===id);return asset?<TopicAsset key={id} {...{client,topicId,message,asset,contextOf}}
    tileWidth={Math.min(mediaWidth,width||mediaWidth)} checked={selectedAssets.includes(id)} disabled={disabled} onToggle={()=>onAsset(asset)}/>:null;};
  return <TopicMaterial id={'topic-original-message-' + message.id} selectId={'topic-message-' + message.id}
    label={'选择消息：' + (text.slice(0,24) || (content.forwarded.length?'聊天记录':'附件消息'))} selected={allChosen} mixed={selected&&!allChosen} disabled={disabled} onSelect={()=>onMessage()}
    header={<View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
      <Text style={[topicTypography.detailLabel, { color: c.foregroundMuted }]}>{senderName(message)}</Text>
      <Text style={[topicTypography.metadata, { color: c.foregroundMuted }]}>{topicTime(message.createdAt)}</Text>
    </View>}
    actions={onContext ? <TopicIcon icon="MessagesSquare" label="查看上下文" onPress={onContext} /> : null}
    assets={attachments.length ? attachments.map(asset => <TopicAsset key={asset.id} {...{ client, topicId, message, asset, contextOf }}
      tileWidth={mediaWidth} checked={selectedAssets.includes(asset.id)} disabled={disabled} onToggle={() => onAsset(asset)} />) : undefined}>
    <MessagePartContent {...{content,renderAsset}} selection={(key,label)=><Check id={'topic-part-select-'+message.id+'-'+key} label={label}
      checked={partKeys(message,key).every(part=>chosen.includes(part))} mixed={partKeys(message,key).some(part=>chosen.includes(part))&&!partKeys(message,key).every(part=>chosen.includes(part))} disabled={disabled} onPress={()=>onMessage(key)}/>}/>
  </TopicMaterial>;
}
export function ContextDialog({ client, topicId, group, anchor, selected, selectedParts, frozen, selectedAssets, onMessage, onAsset, onClose, disabled }: {
  client: TopicsClient; topicId: string; group?:import('../../../shared/extensions/project-communications/topics').WatchedGroup & {sourceAccountId?:string}; anchor: string; selected: string[]; selectedParts?:Record<string,string[]>; frozen?:ArchiveMessage[]; selectedAssets: string[]; onMessage: (message: ArchiveMessage,part?:string) => void; onAsset: (message: ArchiveMessage, asset: ArchiveAsset) => void; onClose: () => void; disabled?: boolean;
}) {
  const query = useQuery({ queryKey: ['archive-context', client.scopeKey, topicId, anchor, group], queryFn: () => client.call<{ items: ArchiveMessage[] }>(group?{action:'group.context',group,messageId:anchor}:{ action: 'context', topicId, messageId: anchor }),
    enabled: client.active, retry: false, refetchOnWindowFocus: false,
    staleTime: query => pendingTopicAssets(query.state.data) ? TOPIC_ASSET_REFRESH_MS : 0,
    refetchInterval: query => client.active && pendingTopicAssets(query.state.data) ? TOPIC_ASSET_REFRESH_MS : false,
    refetchIntervalInBackground: false });
  return <Dialog title="上下文" onClose={onClose} width={780} height={700} footer={<Button onPress={onClose}>完成</Button>}>
    <ScrollView contentContainerStyle={{ padding: 14 }}>
      {query.isLoading ? <ActivityIndicator /> : null}{query.error ? <Label warning>{topicError(query.error.message)}</Label> : null}
      {query.data?.items.map(message=>frozen?.find(saved=>saved.id===message.id)||message).map(message => <OriginalMessage key={message.id} {...{ client, topicId, message, disabled }} contextOf={anchor} selected={selected.includes(message.id)} selectedParts={selectedParts?.[message.id]} selectedAssets={selectedAssets}
        onMessage={part => onMessage(message,part)} onAsset={asset => onAsset(message, asset)} />)}
    </ScrollView>
  </Dialog>;
}
