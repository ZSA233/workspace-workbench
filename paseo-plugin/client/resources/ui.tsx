import { useEffect, useRef, useState as useChoiceState, type ReactNode } from 'react';
import { BackHandler, Platform, Pressable, Text, View } from 'react-native';
import type { PluginWorkspacePanelProps } from '@getpaseo/plugin/client';
import { Icon, ScrollView, copyText, useToast } from '../native-components';
import { useWorkbenchLocale } from '../i18n';
import { IconButton } from '../components/icon-button';
export type ResourceTheme = PluginWorkspacePanelProps['theme'];
export function RText({ children, theme, muted = false, size = 14, bold = false, mono = false }: {
    children: ReactNode;
    theme: ResourceTheme;
    muted?: boolean;
    size?: number;
    bold?: boolean;
    mono?: boolean;
}) { return <Text selectable style={{ fontSize: size, lineHeight: size * 1.5, fontVariant: ['tabular-nums'], color: muted ? theme.colors.foregroundMuted : theme.colors.foreground, fontWeight: bold ? '600' : '400', ...(mono ? { fontFamily: 'monospace' } : {}) }}>{children}</Text>; }
export function RButton({ label, onPress, theme, primary = false, disabled = false, id }: {
    label: string;
    onPress: () => void;
    theme: ResourceTheme;
    primary?: boolean;
    disabled?: boolean;
    id?: string;
}) { return <Pressable testID={id} accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={{ minHeight: 44, paddingHorizontal: 16, paddingVertical: 10, justifyContent: 'center', alignItems: 'center', borderRadius: 6, borderWidth: 1, borderColor: primary ? theme.colors.accent : theme.colors.border, backgroundColor: primary ? theme.colors.accent : 'transparent', opacity: disabled ? .45 : 1 }}><Text style={{ fontSize: 14, fontWeight: '500', color: primary ? theme.colors.accentForeground : theme.colors.foreground }}>{label}</Text></Pressable>; }
export function Rule({ theme }: {
    theme: ResourceTheme;
}) { return <View style={{ height: 1, backgroundColor: theme.colors.border, marginVertical: 14 }}/>; }
export function Meter({ value, max, theme }: {
    value: number | null | undefined;
    max: number;
    theme: ResourceTheme;
}) { return <View style={{ height: 7, flex: 1, minWidth: 30, borderRadius: 4, backgroundColor: theme.colors.surface2, overflow: 'hidden' }}><View style={{ height: 7, width: `${value == null ? 0 : Math.min(100, Math.max(0, value / Math.max(1, max) * 100))}%`, borderRadius: 4, backgroundColor: theme.colors.accent }}/></View>; }
export function Pair({ label, children, theme, zIndex }: {
    label: string;
    children: ReactNode;
    theme: ResourceTheme;
    zIndex?: number;
}) { return <View style={{ zIndex, flexDirection: 'row', gap: 16, paddingVertical: 7, alignItems: 'flex-start' }}><View style={{ width: '29%', minWidth: 64, maxWidth: 104, flexShrink: 0 }}><RText theme={theme} muted>{label}</RText></View><View style={{ flex: 1, minWidth: 0 }}>{typeof children === 'string' || typeof children === 'number' ? <RText theme={theme}>{children}</RText> : children}</View></View>; }
export function CopyValue({ value, theme }: {
    value: string;
    theme: ResourceTheme;
}) { const toast = useToast(), zh = useWorkbenchLocale() === 'zh-CN'; return <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}><View style={{ flex: 1, minWidth: 0 }}><RText theme={theme} mono size={12}>{value}</RText></View><IconButton label={zh ? '复制' : 'Copy'} icon="Copy" color={theme.colors.foregroundMuted} touch onPress={() => { void copyText(value).then(() => toast.show(zh ? '已复制' : 'Copied')).catch(() => toast.error(zh ? '复制失败' : 'Copy failed')); }}/></View>; }
/** User-opened in-panel inspector. Keeps chat/layout intact; never opens on errors. */
export function ResourceDrawer({ title, children, footer, onClose, onBack, onEscape, theme, mobile = false, scrollable = true }: {
    onBack?: () => void;
    onEscape?: () => void;
    scrollable?: boolean;
    title: string;
    children: ReactNode;
    footer?: ReactNode;
    onClose: () => void;
    theme: ResourceTheme;
    mobile?: boolean;
}) {
    const zh = useWorkbenchLocale() === 'zh-CN';
    const ref = useRef<any>(null), close = useRef(onClose), back = useRef(onClose);
    close.current = onEscape ?? onClose;
    back.current = onBack ?? onClose;
    useEffect(() => { const listener = BackHandler?.addEventListener?.('hardwareBackPress', () => { back.current(); return true; }); return () => listener?.remove(); }, []);
    useEffect(() => {
        if (Platform.OS !== 'web')
            return;
        const document = (globalThis as any).document;
        if (!document)
            return;
        const previous = document.activeElement, node = ref.current;
        const selector = 'button,[role="button"],input,select,textarea,[tabindex="0"]';
        const first = () => node?.querySelector(selector);
        if (!node?.contains(document.activeElement)) first()?.focus();
        const key = (e: any) => { if (e.defaultPrevented || e.isComposing) return; if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            close.current();
        } if (e.key === 'Tab') {
            const nodes = [...(node?.querySelectorAll(selector) || [])].filter((n: any) => !n.disabled && n.getClientRects().length) as any[];
            if (!nodes.length)
                return;
            const index = nodes.indexOf(document.activeElement);
            if (e.shiftKey && index <= 0) {
                e.preventDefault();
                nodes.at(-1).focus();
            }
            else if (!e.shiftKey && (index < 0 || index === nodes.length - 1)) {
                e.preventDefault();
                nodes[0].focus();
            }
        } };
        document.addEventListener('keydown', key, true);
        return () => { document.removeEventListener('keydown', key, true); previous?.focus?.(); };
    }, []);
    return <View style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, zIndex: 50, flexDirection: mobile ? 'column' : 'row', justifyContent: 'flex-end' }}>
    <Pressable accessibilityLabel={zh ? '关闭详情' : 'Close details'} onPress={onClose} style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: 'rgba(0,0,0,0.16)' }}/>
    <View ref={ref} accessibilityViewIsModal {...(Platform.OS === 'web' ? { role: 'dialog', 'aria-modal': true, 'aria-label': title } as any : {})} style={{ width: mobile ? '100%' : 430, maxWidth: '100%', maxHeight: mobile ? '88%' : '100%', height: mobile ? '72%' : '100%', flexShrink: 0, backgroundColor: theme.colors.surface1, borderColor: theme.colors.border, borderWidth: 1, borderTopLeftRadius: mobile ? 18 : 0, borderTopRightRadius: mobile ? 18 : 0, overflow: 'hidden' }}>
      {mobile && <View style={{ width: 38, height: 3, borderRadius: 4, backgroundColor: theme.colors.foregroundMuted,
        opacity: 0.4, alignSelf: 'center', marginTop: 9 }}/>}
      <View style={{ paddingHorizontal: mobile ? 12 : 18, paddingVertical: mobile ? 5 : 9,
        borderBottomWidth: 1, borderColor: theme.colors.border, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {onBack && <IconButton label={zh ? '返回' : 'Back'} icon="ArrowLeft" color={theme.colors.foregroundMuted} touch onPress={onBack}/>}
        <Text accessibilityRole="header" selectable numberOfLines={2} style={{
          flex:1, minWidth:0, color:theme.colors.foreground, fontSize:mobile?16:18, lineHeight:22, fontWeight:'600',
        }} {...(Platform.OS === 'web' ? {title} : {})}>{title}</Text>
        <IconButton label={zh ? '关闭' : 'Close'} icon="X" color={theme.colors.foregroundMuted} touch onPress={onClose}/>
      </View>
      {scrollable ? <ScrollView style={{ flex: 1, flexShrink: 1, minHeight: 0 }}
          contentContainerStyle={{ padding: mobile ? 16 : 22, paddingBottom: 22 }}>{children}</ScrollView>
        : <View style={{flex:1,minHeight:0,paddingHorizontal:mobile?16:22}}>{children}</View>}
      {footer && <View style={{ flexShrink:0,padding:mobile?14:20, borderTopWidth:1, borderColor:theme.colors.border,
        flexDirection:'row', justifyContent:'flex-end', gap:12, flexWrap:'wrap' }}>{footer}</View>}
    </View>
  </View>;
}
export function Disclosure({ title, open, onPress, children, theme }: {
    title: string;
    open: boolean;
    onPress: () => void;
    children: ReactNode;
    theme: ResourceTheme;
}) { return <View style={{ borderTopWidth: 1, borderColor: theme.colors.border, paddingVertical: 8 }}><Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={onPress} style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 }}><Icon name={open ? 'ChevronDown' : 'ChevronRight'} size={18} color={theme.colors.foregroundMuted}/><RText theme={theme}>{title}</RText></Pressable>{open ? children : null}</View>; }
export function Choice<T extends string | number>({ label, value, options, onChange, theme, above=false, compact=false }: {
    compact?: boolean;
    above?: boolean;
    label: string;
    value: T;
    options: {
        value: T;
        label: string;
    }[];
    onChange: (value: T) => void;
    theme: ResourceTheme;
}) {
    const [open, setOpen] = useChoiceState(false), choice = useRef<any>(null);
    useEffect(() => {
        if (!open)
            return;
        const back = BackHandler?.addEventListener?.('hardwareBackPress', () => { setOpen(false); return true; });
        const web = globalThis as any;
        const key = (e: any) => { if (e.key === 'Escape') {
            e.preventDefault();
            e.stopImmediatePropagation();
            setOpen(false);
        } }, outside = (e: any) => { if (!choice.current?.contains?.(e.target))
            setOpen(false); };
        if (Platform.OS === 'web') {
            web.addEventListener('keydown', key, true);
            web.addEventListener('pointerdown', outside, true);
        }
        return () => { back?.remove(); if (Platform.OS === 'web') {
            web.removeEventListener('keydown', key, true);
            web.removeEventListener('pointerdown', outside, true);
        } };
    }, [open]);
    return <View ref={choice} style={{ position: 'relative', zIndex: open ? 100 : 1 }}><Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={{ minHeight: compact?32:40, borderWidth: compact?0:1, borderColor: theme.colors.border, borderRadius: 6, paddingHorizontal: compact?0:12, flexDirection: 'row', alignItems: 'center', gap: compact?4:12, backgroundColor: compact?undefined:theme.colors.surface1 }}><RText theme={theme}>{options.find(o => o.value === value)?.label}</RText><Icon name="ChevronDown" color={theme.colors.foregroundMuted} size={14}/></Pressable>{open ? <View style={{ position: 'absolute', ...(compact ? {top:34,minWidth:112,left:0}:above ? {bottom:44,minWidth:160,right:0} : {top:44,minWidth:'100%',right:0}), padding: 4, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1, borderRadius: 6, zIndex: 100 }}>{options.map(o => <Pressable key={o.value} accessibilityRole="button" onPress={() => { onChange(o.value); setOpen(false); }} style={{ minHeight: 44, paddingHorizontal: 12, justifyContent: 'center', backgroundColor: o.value === value ? theme.colors.surface2 : 'transparent' }}><RText theme={theme}>{o.label}</RText></Pressable>)}</View> : null}</View>;
}
