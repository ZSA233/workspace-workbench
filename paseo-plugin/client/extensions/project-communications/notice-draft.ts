import {noticeTooLong,type NoticePreview} from '../../../shared/extensions/project-communications/project-resources.ts';

export function noticeBody(summary:string,note:string){
  return [summary.trim(),note.trim()].filter(Boolean).join('\n\n');
}

/** Keep the template separate from the signed, final preview. Only the latter
 * can be confirmed. A blank note uses the existing one-request path. */
export async function previewNoticeDraft(
  custom:string|undefined,
  note:string,
  preview:(text?:string)=>Promise<NoticePreview>,
){
  const template=custom===undefined?await preview():undefined;
  const text=template?.text??custom?.trim()??'';
  if(!text)throw Error('requirement_preview_changed');
  const body=noticeBody(text,note);
  if(noticeTooLong(body))throw Error('requirement_notice_too_long');
  const final=template&&!note.trim()?template:await preview(body);
  // The service can add a prefix to text beginning with @. Keep that visible
  // in the editable summary without accidentally making the note part of it.
  const suffix=note.trim()?'\n\n'+note.trim():'';
  const summary=final.text.slice(0,final.text.length-suffix.length);
  if(!summary.trim()||noticeBody(summary,note)!==final.text)throw Error('requirement_preview_changed');
  return {text:summary,preview:final};
}
