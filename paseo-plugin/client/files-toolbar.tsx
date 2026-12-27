import { useState, type ReactNode } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import type { PluginWorkspacePanelProps } from '@getpaseo/plugin/client';
import { Icon, TextInput } from './native-components';

type Props = {
  colors: PluginWorkspacePanelProps['theme']['colors'];
  start?: ReactNode;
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
  const [width, setWidth] = useState(0);
  const compact = width < (zh ? 645 : 820) * Math.max(fontScale, 1) || !dense;
  const showNames = dense && (zh ? width >= 320 : width >= 470) && fontScale <= 1.1;
  const sendCaption = zh ? (width < 388 ? '发送' : '发送到钉钉') : 'Send';
  const action = (icon: string, name: string, onPress: () => void, disabled = false, caption?: string) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityState={{ disabled }}
      {...(Platform.OS === 'web' ? { title: name } : {})}
      onPress={onPress}
      disabled={disabled}
      style={({ hovered, pressed }: any) => ({
        flexDirection: 'row',
        justifyContent: 'center',
        alignItems: 'center',
        gap: 5,
        minWidth: dense ? 30 : 44,
        minHeight: dense ? 30 : 44,
        paddingHorizontal: caption ? 7 : 4,
        borderRadius: 5,
        opacity: disabled ? 0.42 : 1,
        backgroundColor: !disabled && (hovered || pressed) ? c.surface2 : 'transparent',
      })}
    >
      <Icon name={icon} size={15} color={c.foreground} />
      {caption ? <Text style={{ fontSize: 12, color: c.foreground }}>{caption}</Text> : null}
    </Pressable>
  );
  const search = (
    <TextInput
      value={filter}
      onChangeText={onFilter}
      placeholder={zh ? '筛选文件或目录' : 'Filter files or folders'}
      placeholderTextColor={c.foregroundMuted}
      accessibilityLabel={zh ? '筛选已加载的文件或目录' : 'Filter loaded files or folders'}
      style={{
        flex: 1,
        minWidth: 62,
        height: Math.max(dense ? 30 : 38, Math.ceil(16 * fontScale) + 6),
        marginHorizontal: 3,
        paddingHorizontal: 8,
        paddingVertical: 2,
        fontSize: 12,
        color: c.foreground,
        backgroundColor: c.surface1,
        borderWidth: 1,
        borderColor: c.border,
        borderRadius: 5,
      }}
    />
  );
  return (
    <View
      testID="workbench-files-toolbar"
      onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}
      style={{
        paddingHorizontal: dense ? 11 : 6,
        paddingVertical: 4,
        flexDirection: compact ? 'column' : 'row',
        gap: 4,
        borderBottomWidth: 1,
        borderBottomColor: c.border,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
        {start}
        {compact ? search : null}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: dense ? 2 : 0 }}>
        {onSend
          ? action(
              'Send',
              zh ? '发送到钉钉' : 'Send to DingTalk',
              onSend,
              sendDisabled,
              showNames && width >= 340 ? sendCaption : undefined,
            )
          : null}
        {dense ? <View style={{ width: 1, height: 15, backgroundColor: c.border, marginHorizontal: 4 }} /> : null}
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
        {Platform.OS === 'web'
          ? action('FolderUp', zh ? '上传目录' : 'Upload folder', () => onUpload(true), readOnly)
          : null}
        {action('FolderPlus', zh ? '+ 文件夹' : '+ Folder', onFolder, readOnly, dense && width >= 920 ? (zh ? '新建文件夹' : 'Create folder') : undefined)}
        {action('RefreshCw', zh ? '↻ 刷新' : '↻ Refresh', onRefresh)}
        {action('Ellipsis', zh ? '更多文件操作' : 'More file actions', onMore)}
      </View>
      {!compact ? search : null}
    </View>
  );
}
