import { type ReactNode } from 'react';
import { Platform, Text, View } from 'react-native';
import { useColors } from '../extensions/project-communications/ui';
import { Icon } from '../native-components';
import { workbenchTones } from '../theme';

export function SkillHeader({ title, path, children }: { title: string; path?: string; children?: ReactNode }) {
  const c = useColors();
  return <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 5, paddingHorizontal: 10,
    gap: 10, backgroundColor: workbenchTones(c).hover, borderRadius: 5, minHeight: 40 }}>
    <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 13 }}>
      <Text accessibilityRole="header" style={{ color: c.foreground, fontSize: 15, fontWeight: '600', lineHeight: 22 }}>{title}</Text>
      {path && <Text selectable testID="project-skills-path" {...(Platform.OS === 'web' ? {title:path} : {})}
        style={{ fontSize: 12, lineHeight: 18, color: c.foregroundMuted, flexShrink: 1, maxWidth:'100%' }}>{path}</Text>}
    </View>
    {children}
  </View>;
}

export function SkillSummary({ icon, title, description, enabled, modified, warning, narrow, children }: {
  narrow: boolean;
  icon: string; title: string; description?: string; enabled: boolean; modified?: boolean; warning?: string; children?: ReactNode;
}) {
  const colors = useColors(), tones = workbenchTones(colors);
  const status = <View style={{ alignItems: 'center', flexDirection: 'row', gap: 6 }}>
    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: modified ? tones.warn : enabled ? tones.good : colors.foregroundMuted }}/>
    <Text style={{ fontSize: 12, lineHeight: 18, color: modified ? tones.warn : enabled ? tones.good : colors.foregroundMuted }}>{modified ? '文件已变更' : enabled ? '已启用' : '未启用'}</Text>
  </View>;
  return <View style={{ flexDirection: 'row', alignItems: narrow ? 'flex-start' : 'center', paddingHorizontal: narrow ? 3 : 12, gap: narrow ? 9 : 14 }}>
    <View style={{ marginTop: narrow ? 2 : 0 }}><Icon name={icon} color={tones.blue} size={narrow ? 18 : 24}/></View>
    <View style={{ flex: 1, gap: 3, minWidth: 0 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 9 }}>
        <Text style={{ fontSize: 14, lineHeight: 21, fontWeight: '600', color: colors.foreground }}>{title}</Text>
        {narrow && status}
      </View>
      {description && <Text selectable style={{ fontSize: 12, lineHeight: 18, color: colors.foregroundMuted }}>{description}</Text>}
      {warning && <Text selectable style={{ fontSize: 12, lineHeight: 18, color: tones.warn }}>{warning}</Text>}
    </View>
    {!narrow && status}
    <View style={{ minWidth: narrow ? 0 : 132, maxWidth: narrow ? 80 : undefined, flexDirection: narrow ? 'column' : 'row',
      alignItems: 'flex-end', justifyContent: 'flex-end', gap: 6 }}>{children}</View>
  </View>;
}
