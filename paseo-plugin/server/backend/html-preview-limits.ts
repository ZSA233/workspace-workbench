import { htmlSizeMessage, type HtmlSizeKind } from '../../shared/html-preview.ts';
import { WorkbenchError } from './storage.ts';

export function checkHtmlSize(kind:HtmlSizeKind, bytes:number, limit:number) {
  if (bytes <= limit) return;
  throw new WorkbenchError('html_preview_limit', htmlSizeMessage(kind, bytes, limit, false), {
    messageZh: htmlSizeMessage(kind, bytes, limit, true),
  });
}
