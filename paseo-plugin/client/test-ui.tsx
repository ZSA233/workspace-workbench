import type { PluginWorkspacePanelProps } from '@getpaseo/plugin/client';
import { createElement, type ReactNode } from 'react';
import { Platform, Pressable, Text, View, type TextStyle } from 'react-native';
import type { TestVersion } from '../shared/test-observation';
import { Icon } from './native-components';
import { evidenceParts } from './test-observation';
import { workbenchTones } from './theme';

type Colors = PluginWorkspacePanelProps['theme']['colors'];
export function testUI(c: Colors, zh: boolean, width: number, height: number) {
  const wide = width >= 910;
  const phone = width < 540;
  const roomy = width >= 1240 && height >= 880;
  const touch = Platform.OS !== 'web' || Boolean((globalThis as any).matchMedia?.('(pointer: coarse)').matches);
  const pad = phone ? 14 : width >= 1240 ? 22 : 17;
  return {
    c, zh, width, wide, phone, roomy, pad, touch, tones: workbenchTones(c),
    rowHeight: touch || roomy ? 44 : width >= 1050 && height >= 720 ? 38 : 34,
    text: { fontSize: roomy ? 15 : width >= 1050 ? 14 : 13, lineHeight: 20, color: c.foreground } as TextStyle,
    meta: { fontSize: roomy ? 13 : 12, lineHeight: 18, color: c.foregroundMuted } as TextStyle,
    heading: { fontSize: roomy ? 18 : 16, lineHeight: 22, color: c.foreground, fontWeight: '600' } as TextStyle,
  };
}
export type UI = ReturnType<typeof testUI>;
export const line = { flexDirection: 'row', alignItems: 'center' } as const;
export const grow = { flex: 1, minWidth: 0 } as const;
export const figures: TextStyle = { fontVariant: ['tabular-nums'] };
export const wrapIdentifier = Platform.OS === 'web'
  ? { overflowWrap: 'anywhere', textWrap: 'balance' } as TextStyle : undefined;

/** Soft breaks preserve the exact identifier in selection, copy and search. */
export function identifierText(value: string): ReactNode {
  if (Platform.OS !== 'web' || value.length < 16) return value;
  const parts = value.split(/([/_]+|::)/);
  if (parts.length === 1) return value;
  return parts.flatMap((part, i) => i % 2 && parts[i + 1] ? [part, createElement('wbr', { key: i })] : [part]);
}
export const hint = (title: string) => Platform.OS === 'web' ? { title } : {};
export const disclosure = (expanded?: boolean) => Platform.OS === 'web'
  ? { 'aria-expanded': expanded } : { accessibilityState: { expanded } };

export function Details({ ui, children }: { ui: UI; children: ReactNode }) {
  return <View style={{ borderLeftWidth: 2, borderLeftColor: ui.tones.blue, backgroundColor: ui.c.surface1,
    gap: 5, paddingVertical: 10, paddingHorizontal: 12, minWidth: 0 }}>
    {children}
  </View>;
}

export function Info({ ui, label, open, onPress }: { ui: UI; label: string; open: boolean; onPress(): void }) {
  const size = ui.touch ? 44 : 32;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} {...disclosure(open)}
    {...hint(label)} onPress={onPress} style={({ hovered, pressed }: any) => ({
      width: size, height: size, justifyContent: 'center', alignItems: 'center', marginRight: (16 - size) / 2,
      borderRadius: 6, backgroundColor: hovered || pressed ? ui.tones.hover : undefined,
    })}>
    <Icon name="Info" size={16} color={open ? ui.tones.blue : ui.c.foregroundMuted}/>
  </Pressable>;
}

export function Link({ ui, text, onPress, open }: { ui: UI; text: string; onPress(): void; open?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={text} {...disclosure(open)}
    onPress={onPress} style={({ hovered, pressed }: any) => ({ ...line, gap: 4, alignSelf: 'flex-start',
      minHeight: ui.touch ? 42 : 32, opacity: hovered || pressed ? 0.78 : 1 })}>
    <Text style={[ui.text, { color: ui.tones.blue, flexShrink: 1 }]}>{text}</Text>
    <Icon name={open === false ? 'ChevronRight' : 'ChevronDown'} size={14} color={ui.tones.blue}/>
  </Pressable>;
}

export function Version({ ui, version }: { ui: UI; version: TestVersion }) {
  return <>
    <Text selectable style={ui.meta}>{ui.zh ? '快照' : 'Snapshot'} · {version.id}</Text>
    {version.incomplete && <Text style={[ui.meta, { color: ui.tones.warn }]}>{ui.zh ? '仓库信息不完整' : 'Incomplete repository information'}</Text>}
    {version.repositories.map(repo => <Text key={repo.path} selectable style={[ui.meta, figures]}>
      {repo.path} · {repo.head.slice(0, 12)}{repo.dirty ? (ui.zh ? ' · 有改动' : ' · uncommitted') : ''}
    </Text>)}
  </>;
}

export function Evidence({ ui, value, previous, color }: { ui: UI; value: string; previous?: string; color?: string }) {
  const { prefix, body } = evidenceParts(value);
  const repeated = previous && prefix === evidenceParts(previous).prefix;
  return <View style={{ gap: 2, minWidth: 0 }} {...hint(value)}>
    {!!prefix && !repeated && <Text selectable style={[ui.meta, wrapIdentifier, { marginTop: 4 }]}>{identifierText(prefix)}</Text>}
    <Text selectable accessibilityLabel={value} style={[ui.meta, wrapIdentifier, { color: color || ui.c.foreground }]}>{identifierText(body)}</Text>
  </View>;
}
