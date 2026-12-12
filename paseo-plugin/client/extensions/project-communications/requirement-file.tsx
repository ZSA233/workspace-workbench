import { createElement, useEffect, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { openExternalUrl } from '@getpaseo/plugin/client';
import { canSave, decode, pickSaveDestination, type SaveWriter } from '../../files-platform';
import { desktopDownloadDestination } from '../../desktop-file-save';
import {
  requirementUrl,
  type RequirementOriginal,
  type RequirementSource,
} from '../../../shared/extensions/project-communications/requirements';
import { Button, Label, Row, useColors } from './ui';

const web = globalThis as any;
const browserSave =
  Platform.OS === 'web' &&
  web.document?.createElement &&
  web.URL?.createObjectURL &&
  web.Blob &&
  !/\bAccessPocket\//.test(web.navigator?.userAgent || '');

export function requirementFileName(name: string, data?: RequirementOriginal) {
  if (!data || !/^(附件|文件|图片|attachment|file|image)$/i.test(name)) return name;
  if (data.preview === 'image') return '图片.' + data.mimeType.slice(6);
  if (data.preview === 'pdf') return '附件.pdf';
  return name;
}

// A preview is never a remote attachment URL. The browser receives only
// the already verified PDF and can release it as soon as the dialog closes.
function Pdf({ data }: { data: RequirementOriginal }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const blob = new web.Blob([decode(data.base64)], { type: 'application/pdf' });
    const local = web.URL.createObjectURL(blob);
    setUrl(local);
    return () => web.URL.revokeObjectURL(local);
  }, [data]);
  return url ? (
    createElement(
      'object',
      {
        data: url,
        type: 'application/pdf',
        'aria-label': 'PDF 预览',
        style: { width: '100%', height: 440 },
      },
      '当前浏览器无法显示 PDF，请保存原件查看。',
    )
  ) : (
    <Label muted>正在打开 PDF…</Label>
  );
}

export function RequirementFile({
  source,
  name,
  data,
  message,
}: {
  source?: RequirementSource;
  name: string;
  data?: RequirementOriginal;
  message?: string;
}) {
  const c = useColors();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const extension = /\.([a-z0-9]{1,12})$/i.exec(name)?.[1]?.toUpperCase();
  const format = extension ? extension + ' 文件' : data?.preview === 'text' ? '文本文件' : '附件';
  const save = async () => {
    if (!data || busy) return;
    setBusy(true);
    setError('');
    const filename = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '') || '附件';
    let writer: SaveWriter | undefined;
    try {
      const destination = canSave() ? await pickSaveDestination(filename) : desktopDownloadDestination(filename, web);
      writer = await destination.open();
      await writer.write(decode(data.base64));
      await writer.close();
    } catch (e) {
      await writer?.abort().catch(() => {});
      if ((e as Error).name !== 'AbortError')
        setError(source ? '无法保存，请从钉钉原表获取附件。' : '无法保存，请从原消息或原站获取附件。');
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 10 }}>
      {data ? (
        <Label muted>
          {format} · {data.size.toLocaleString()} 字节
        </Label>
      ) : null}
      {data?.preview === 'text' ? (
        <>
          {data.truncated ? <Label muted>仅预览前 64 KiB</Label> : null}
          <Text selectable style={{ color: c.foreground, fontSize: 13, lineHeight: 20 }}>
            {data.textPreview}
          </Text>
        </>
      ) : data?.preview === 'pdf' &&
        Platform.OS === 'web' &&
        web.navigator?.pdfViewerEnabled &&
        web.URL?.createObjectURL &&
        web.Blob ? (
        <Pdf data={data} />
      ) : (
        <Label>
          {message ||
            (source ? '此附件无法直接预览，可在钉钉原表查看。' : '此附件无法直接预览，可选择原件发送到会话。')}
        </Label>
      )}
      <Row>
        {data && (canSave() || browserSave) ? (
          <Button icon="Download" disabled={busy} onPress={() => void save()}>
            保存原件
          </Button>
        ) : null}
        {source ? (
          <Button
            icon="ArrowUpRight"
            onPress={() => void openExternalUrl(requirementUrl(source)).catch(() => setError('无法打开钉钉原表'))}
          >
            打开钉钉原表
          </Button>
        ) : null}
      </Row>
      {error ? <Label warning>{error}</Label> : null}
    </View>
  );
}
