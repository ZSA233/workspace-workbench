import { noticeTooLong, type NoticePreview } from '../../../shared/extensions/project-communications/project-resources.ts';
import type { RequirementDetail } from '../../../shared/extensions/project-communications/requirements.ts';

type SummaryRow = Pick<RequirementDetail, 'title' | 'description' | 'number' | 'id' | 'effectiveStatus'>;

// Mirror the progress template for immediate editing. This draft has no send authority.
export function noticeTemplate(records: SummaryRow[]) {
  const lines = records.map((row) => {
    const chars = Array.from((row.title || row.description).trim().replace(/\s+/gu, ' '));
    const title = chars.slice(0, 100).join('') + (chars.length > 100 ? '…' : '');
    return '#' + (row.number || row.id) + ' ' + title + ' · ' + row.effectiveStatus;
  });
  return ['本次处理进度', ...lines].join('\n');
}

export function noticeBody(summary: string, note: string) {
  return [summary.trim(), note.trim()].filter(Boolean).join('\n\n');
}

// A note or manual edit freezes the displayed wording. Unmodified defaults
// can still use the live server template. Always show the signed response.
export async function previewNoticeDraft(
  summary: string,
  note: string,
  preview: (text?: string) => Promise<NoticePreview>,
  edited = true,
) {
  const body = noticeBody(summary, note);
  if (!summary.trim()) throw Error('requirement_preview_changed');
  if (noticeTooLong(body)) throw Error('requirement_notice_too_long');
  const final = await preview(edited || note.trim() ? body : undefined);
  const suffix = note.trim() ? '\n\n' + note.trim() : '';
  const text = final.text.slice(0, final.text.length - suffix.length);
  if (!text.trim() || noticeBody(text, note) !== final.text) throw Error('requirement_preview_changed');
  return { text, preview: final };
}
