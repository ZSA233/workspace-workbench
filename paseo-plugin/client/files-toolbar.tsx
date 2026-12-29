import type { ReactNode } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import type { PluginWorkspacePanelProps } from '@getpaseo/plugin/client';
import { Icon } from './native-components';
import { FilterInput } from './components/filter-input';
import { controlTitle } from './components/control-title';

type Props = {
  width: number;
  colors: PluginWorkspacePanelProps['theme']['colors'];
  start?: (narrow: boolean) => ReactNode;
  zh: boolean;
  dense: boolean;
  fontScale: number;
  filter: string;
  onFilter(value: string): void;
  onSend?: () => void;
  onDownload(): void;
  onUpload(folder: boolean): void;
  onFolder(): void;
  onRefresh(): void;
  onMore(): void;
  readOnly: boolean;
  sendDisabled: boolean;
  downloadDisabled: boolean;
};

export function FilesToolbar({
  colors: c,
  width,
  start,
  zh,
  dense,
  fontScale,
  filter,
  onFilter,
  onSend,
  onDownload,
  onUpload,
  onFolder,
  onRefresh,
  onMore,
  readOnly,
  sendDisabled,
  downloadDisabled,
}: Props) {
  const padding = dense ? 11 : 6;
  const target = dense ? 30 : 44;
  const gap = dense ? 2 : 0;
  const divider = dense && !!onSend;
  // Count whole controls, allowing for the separator and inter-button gaps.
  // Keep Download, Upload, Refresh and More. Other actions also live in More.
  const available = width - 2 * padding - (divider ? 9 + gap : 0);
  const slots = Math.floor((available + gap) / (target + gap));
  const showSend = !!onSend && slots >= 5;
  const primaryCount = showSend ? 5 : 4;
  const narrow = width < (zh ? 296 : 400) * Math.max(fontScale, 1);
  const compact = width < (zh ? 645 : 820) * Math.max(fontScale, 1) || !dense;
  const showNames = dense && (zh ? width >= 320 : width >= 470) && fontScale <= 1.1;
  const sendCaption = zh ? (width < 388 ? '发送' : '发送到钉钉') : 'Send';
  const action = (icon: string, name: string, onPress: () => void, disabled = false, caption?: string) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityState={{ disabled }}
      ref={controlTitle(name)}
      onPress={onPress}
      disabled={disabled}
      style={({ hovered, pressed, focused }: any) => ({
        flexDirection: 'row',
        justifyContent: 'center',
        alignItems: 'center',
        gap: 5,
        minWidth: target,
        minHeight: target,
        paddingHorizontal: caption ? 7 : 4,
        borderRadius: 5,
        opacity: disabled ? 0.42 : 1,
        backgroundColor: !disabled && (hovered || pressed || focused) ? c.surface2 : 'transparent',
      })}
    >
      <Icon name={icon} size={15} color={c.foreground} />
      {caption ? <Text style={{ fontSize: 12, color: c.foreground }}>{caption}</Text> : null}
    </Pressable>
  );
  const search = (
    <FilterInput
      colors={c}
      label={zh ? '筛选已加载的文件或目录' : 'Filter loaded files or folders'}
      placeholder={narrow ? (zh ? '筛选' : 'Filter') : zh ? '筛选文件或目录' : 'Filter files or folders'}
      clearLabel={zh ? '清除文件筛选' : 'Clear file filter'}
      value={filter}
      onChange={onFilter}
      height={Math.max(dense ? 32 : 44, Math.ceil(16 * fontScale) + 6)}
    />
  );
  return (
    <View
      testID="workbench-files-toolbar"
      style={{
        paddingHorizontal: padding,
        paddingTop: dense ? 6 : 4,
        paddingBottom: dense ? 6 : 2,
        flexDirection: compact ? 'column' : 'row',
        gap: dense ? 4 : 0,
        borderBottomWidth: 1,
        borderBottomColor: c.border,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, minWidth: 0 }}>
        {start?.(narrow)}
        {compact ? <View style={{ flex: 1, minWidth: 104, flexDirection: 'row' }}>{search}</View> : null}
      </View>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap,
          justifyContent: !dense && width <= 480 ? 'space-between' : 'flex-start',
        }}
      >
        {showSend
          ? action(
              'Send',
              zh ? '发送到钉钉' : 'Send to DingTalk',
              onSend,
              sendDisabled,
              showNames && width >= 340 ? sendCaption : undefined,
            )
          : null}
        {divider && showSend ? <View style={{ width: 1, height: 15, backgroundColor: c.border, marginHorizontal: 4 }} /> : null}
        {action(
          'Download',
          zh ? '下载选中文件' : 'Download selected files',
          onDownload,
          downloadDisabled,
          showNames ? (zh ? '下载' : 'Download') : undefined,
        )}
        {action(
          'Upload',
          zh ? '↑ 上传' : '↑ Upload',
          () => onUpload(false),
          readOnly,
          showNames ? (zh ? '上传' : 'Upload') : undefined,
        )}
        {Platform.OS === 'web' && slots > primaryCount + 1
          ? action('FolderUp', zh ? '上传目录' : 'Upload folder', () => onUpload(true), readOnly)
          : null}
        {slots > primaryCount && action(
          'FolderPlus',
          zh ? '+ 文件夹' : '+ Folder',
          onFolder,
          readOnly,
          dense && width >= 920 ? (zh ? '新建文件夹' : 'Create folder') : undefined,
        )}
        {action('RefreshCw', zh ? '↻ 刷新' : '↻ Refresh', onRefresh)}
        {action('Ellipsis', zh ? '更多文件操作' : 'More file actions', onMore)}
      </View>
      {!compact ? search : null}
    </View>
  );
}
