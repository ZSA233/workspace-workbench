import type { ReactNode } from 'react';
import type { PluginWorkspacePanelProps } from '@getpaseo/plugin/client';
import { Text, View } from 'react-native';
import { Icon } from '../native-components';
import { workbenchTones } from '../theme';

type Props = {
  colors: PluginWorkspacePanelProps['theme']['colors'];
  icon: string;
  title: string;
  detail?: string;
  warning?: boolean;
  children?: ReactNode;
};

/** A single quiet focal point for a pane without data or an active selection. */
export function EmptyState({ colors, icon, title, detail, warning, children }: Props) {
  const tones = workbenchTones(colors);
  return <View style={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 22, gap: 9 }}>
    <View style={{ marginBottom: 4 }}>
      <Icon name={icon} size={28} color={warning ? tones.warn : tones.blue}/>
    </View>
    <Text accessibilityRole="header" style={{ fontSize: 16, lineHeight: 22, fontWeight: '600', color: colors.foreground, textAlign: 'center' }}>{title}</Text>
    {detail && <Text style={{ maxWidth: 360, textAlign: 'center', color: colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>{detail}</Text>}
    {children}
  </View>;
}
