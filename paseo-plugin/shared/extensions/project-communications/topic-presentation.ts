import type { ArchiveMessage, ArchiveTopic } from './topics.ts';

const mediaMarker = /\[(?:图片|视频|媒体|文件|附件)消息\]\s*\(\s*(?:mediaId|fileId|assetId)\s*=[^\r\n)]*\)/g;
const mediaLine = /^[ \t]*\[(?:图片|视频|媒体|文件|附件)(?:消息)?\][ \t]*$/gm;
const mediaEnvelope = /\[(?:图片|视频|媒体|文件|附件)消息\]\s*\(\s*(?:mediaId|fileId|assetId)\s*=([^\r\n)]*)\)\s*fileName=[^\r\n]*?\s+url[:：][ \t]*([^\s]+)(?:[ \t]*注意[:：][ \t]*如需下载[ \t]*使用[ \t]*dws[ \t]+chat[ \t]+message[ \t]+download-media[ \t]*命令下载[。.]?)?/g;
const genericTitles = new Set(['群反馈', '反馈排查', '新话题', '单聊问题', '问题排查', '附件反馈']);

export type RecordAttention = 'active' | 'settled' | 'neutral';
const settledStates = new Set([
  'closed', 'resolved', 'completed', 'done', 'finished', 'verified', 'archived', 'cancelled', 'canceled',
  '已关闭', '已解决', '已完成', '已结束', '已验证', '已归档', '已取消',
]);
const activeStates = new Set([
  'open', 'new', 'active', 'assigned', 'inprogress', 'reopen', 'reopened', 'unresolved', 'todo',
  '新建', '待处理', '处理中', '进行中', '跟进中', '继续跟进', '待修复', '待解决',
  '未解决', '未完成', '未关闭', '重新打开', '重新开启', '重新激活',
]);

/** Both sources share visual attention levels while retaining their original status labels. */
export function recordAttention(status?: string): RecordAttention {
  const key = (status || '').trim().replace(/^(?:归属暂定|已确认)\s*·\s*/, '').toLowerCase().replace(/[\s_-]+/g, '');
  if (settledStates.has(key)) return 'settled';
  if (activeStates.has(key)) return 'active';
  // Unknown project workflow labels remain visible until their meaning is known.
  return 'neutral';
}

/** A display projection only: source text and its version remain untouched. */
export function messageText(message: Pick<ArchiveMessage, 'text' | 'displayText'> & Partial<Pick<ArchiveMessage, 'assets'>>) {
  const text = typeof message.displayText === 'string' ? message.displayText : message.text || '';
  if (!message.assets?.length) return text;
  // Only a complete, known video transport envelope is hidden. Ordinary URLs,
  // captions and fileName examples remain user content.
  const video = message.assets.some(asset => asset.kind === 'video' || asset.mimeType === 'video' || asset.mimeType?.startsWith('video/'));
  const clean = text.replace(mediaEnvelope, (match,reference:string,url:string)=>reference.trim()===url?'':match).replace(mediaMarker, '').replace(mediaLine, '').trim();
  const projected = video ? clean.replace(/^fileName\s*=\s*[^\r\n]+?\.(?:mp4|mov|webm)\s+url\s*:\s*@[^\s]+\s*$/i, '') : clean;
  return projected.replace(/\n{3,}/g, '\n\n').trim();
}

function titleText(value: string | undefined) {
  return (value || '').replace(mediaMarker, '')
    // Archive headings can end halfway through a native media identifier.
    .replace(/\[(?:图片|视频|媒体|文件|附件)消息\]\s*(?:\(\s*mediaId=[\s\S]*|$)/g, '')
    .replace(mediaLine, '').replace(/\[消息:[^\]]+\]/g, '').replace(/\s+/g, ' ').trim();
}

/** Match the archive workbench's title / issue / question / preview priority. */
export function topicTitle(topic: Pick<ArchiveTopic, 'title'> & Partial<Pick<ArchiveTopic, 'issueSummary' | 'question' | 'preview'>>) {
  const choices = [topic.title, topic.issueSummary, topic.question, topic.preview].map(titleText).filter(Boolean);
  const attachment = [topic.title, topic.question, topic.preview].some(value => /\[(?:图片|视频|媒体|文件|附件)/.test(value || ''));
  return Array.from(choices.find(value => !genericTitles.has(value)) || choices[0] || (attachment ? '附件反馈' : '待补充问题')).slice(0, 160).join('');
}

export function topicTime(value: number, now = Date.now()) {
  const date = new Date(value), current = new Date(now);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  const clock = pad(date.getHours()) + ':' + pad(date.getMinutes());
  const day = [date.getFullYear(), date.getMonth(), date.getDate()];
  if (day[0] === current.getFullYear() && day[1] === current.getMonth() && day[2] === current.getDate()) return clock;
  return (day[0] === current.getFullYear() ? '' : day[0] + '-') + pad(day[1] + 1) + '-' + pad(day[2]) + ' ' + clock;
}
