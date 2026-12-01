import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { copyText, TextInput } from './native-components';
import type { FilePathTarget } from './file-paths';
import { observerAccent } from './theme';

/** Copying a path never invokes the file-transfer clipboard or closes its menu. */
export function FilePathActions({ paths, theme, zh, layout = 'inline' }: { paths: FilePathTarget[]; theme: any; zh: boolean; layout?: 'inline' | 'menu' }) {
  const c = theme.colors, accent = observerAccent(theme);
  const [feedback, setFeedback] = useState<{ text: string; fallback?: string }>();
  const [pending, setPending] = useState(false);
  const copy = (kind: 'relative' | 'absolute') => {
    const text = paths.map(path => path[kind]).join('\n');
    setPending(true); setFeedback(undefined);
    void copyText(text).then(() => setFeedback({ text: zh ? `已复制${kind === 'relative' ? '相对' : '绝对'}路径` : `${kind === 'relative' ? 'Relative' : 'Absolute'} path copied` }))
      .catch(() => setFeedback({ text: zh ? '无法访问剪贴板，请在下方选中复制' : 'Clipboard unavailable. Select and copy below.', fallback: text }))
      .finally(() => setPending(false));
  };
  return <View testID="files-path-actions" style={{ gap: 4 }}>
    <View style={{ flexDirection: layout === 'menu' ? 'column' : 'row', flexWrap: 'wrap', gap: layout === 'menu' ? 0 : 4 }}>
      {(['relative', 'absolute'] as const).map(kind => {
        const label = zh ? `复制${kind === 'relative' ? '相对' : '绝对'}路径` : `Copy ${kind} path`;
        const disabled = pending || !paths.length || paths.some(path => !path[kind]);
        return <Pressable key={kind} accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={() => copy(kind)} style={{ minHeight: layout === 'menu' ? 36 : undefined, justifyContent: 'center', paddingHorizontal: 9, paddingVertical: 8, opacity: disabled ? 0.4 : 1 }}>
          <Text style={{ color: layout === 'menu' ? c.foreground : accent, fontSize: 12 }}>{label}</Text>
        </Pressable>;
      })}
    </View>
    {feedback ? <Text accessibilityLiveRegion="polite" style={{ paddingHorizontal: 9, color: feedback.fallback ? c.statusWarning || '#eabf6c' : accent, fontSize: 11 }}>{feedback.text}</Text> : null}
    {feedback?.fallback ? <TextInput accessibilityLabel={zh ? '手动复制路径' : 'Copy path manually'} value={feedback.fallback} readOnly multiline selectTextOnFocus style={{ color: c.foreground, fontSize: 12, borderWidth: 1, borderColor: c.border, padding: 8, maxHeight: 120, marginHorizontal: 9 }} /> : null}
  </View>;
}
