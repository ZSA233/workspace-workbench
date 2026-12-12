import { isUtf8 } from 'node:buffer';
import { canonicalArtifactMimeType } from '../shared/artifact-limits.ts';
import type { RequirementOriginal } from '../shared/extensions/project-communications/requirements.ts';

// Use the authenticated original, including for older snapshots where both the
// attachment projection and the HTTP response said application/octet-stream.
export function requirementSignature(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  const head = bytes.toString('latin1', 0, 12);
  if (/^GIF8[79]a/.test(head)) return 'image/gif';
  if (head.startsWith('RIFF') && head.slice(8) === 'WEBP') return 'image/webp';
  if (/^%PDF-\d\.\d/.test(head) && bytes.subarray(-1024).includes('%%EOF')) return 'application/pdf';
  if (head.slice(4, 8) === 'ftyp') {
    const brand = head.slice(8);
    if (brand === 'qt  ') return 'video/quicktime';
    if (/^(?:mp4[12]|isom|iso[2-6]|avc1|M4V )$/.test(brand)) return 'video/mp4';
  }
  if (bytes.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163])) && bytes.subarray(0, 128).includes('webm'))
    return 'video/webm';
}

export function requirementPreview({ bytes, mimeType }: { bytes: Buffer; mimeType: string }): RequirementOriginal {
  const signature = requirementSignature(bytes);
  const original = {
    mimeType: signature || canonicalArtifactMimeType(mimeType),
    size: bytes.length,
    base64: bytes.toString('base64'),
  };
  if (signature?.startsWith('image/')) return { ...original, preview: 'image' };
  if (signature === 'application/pdf') return { ...original, preview: 'pdf' };
  if (original.mimeType.startsWith('video/')) return { ...original, preview: 'video' };

  // Always render as plain text. Truncate only the view, on a UTF-8 boundary.
  const limit = 64 * 1024;
  if (isUtf8(bytes) && !bytes.includes(0)) {
    const truncated = bytes.length > limit;
    const textPreview = new TextDecoder().decode(bytes.subarray(0, limit), { stream: truncated });
    if (textPreview.trim() && !/[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(textPreview))
      return { ...original, preview: 'text', textPreview, truncated };
  }
  return { ...original, preview: 'file' };
}
