import { useMemo } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import type { CacheWorkspaceUsage } from '../../shared/cache-management';
import { cacheUsageText, rankByUsage } from '../cache-presentation';
import { useWorkbenchLocale } from '../i18n';
import { touchInput } from '../input-mode';
import { FlatList, Icon } from '../native-components';
import { workbenchTones } from '../theme';
import { FilterInput } from './filter-input';
import type { ResourceTheme } from '../resources/ui';

type Props = {
  ranked: CacheWorkspaceUsage[];
  theme: ResourceTheme;
  search: string;
  ascending: boolean;
  onSearch(value: string): void;
  onSort(): void;
  onOpen(instance: string): void;
};

/** Keep the query and sorting controls visible while the workspace list scrolls. */
export function CacheWorkspaceList({ ranked, theme, search, ascending, onSearch, onSort, onOpen }: Props) {
  const zh = useWorkbenchLocale() === 'zh-CN', c = theme.colors;
  const touch = touchInput(), tones = workbenchTones(c);
  const sorted = useMemo(() => ascending ? rankByUsage(ranked, true) : ranked, [ranked, ascending]);
  const rows = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase();
    return needle ? sorted.filter(row => [row.displayName, row.id].some(text => text.toLocaleLowerCase().includes(needle))) : sorted;
  }, [search, sorted]);
  const sortLabel = ascending ? (zh ? '按占用升序' : 'Smallest first') : (zh ? '按占用降序' : 'Largest first');
  const placeholder = zh ? '搜索工作区' : 'Search Workspaces';
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <View style={{ flexDirection: 'row', marginTop: 12 }}>
        <FilterInput
          testID="cache-search" colors={c} label={placeholder} placeholder={placeholder}
          clearLabel={zh ? '清除搜索' : 'Clear search'} focusOnOpen value={search} onChange={onSearch}
        />
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1, borderColor: c.border }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, fontVariant: ['tabular-nums'] }}>
          {rows.length} / {ranked.length}
        </Text>
        <Pressable
          testID="cache-sort" accessibilityRole="button" accessibilityLabel={sortLabel} onPress={onSort}
          style={({ hovered, pressed }: any) => ({
            flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6, minHeight: touch ? 44 : 36, borderRadius: 5,
            backgroundColor: hovered || pressed ? tones.hover : 'transparent',
          })}
        >
          <Text style={{ color: tones.blue, fontSize: 12 }}>{sortLabel}</Text>
          <Icon name={ascending ? 'ChevronUp' : 'ChevronDown'} size={14} color={tones.blue}/>
        </Pressable>
      </View>
      <FlatList
        testID="cache-workspace-list" data={rows} keyExtractor={item => item.instance}
        initialNumToRender={12} windowSize={5} maxToRenderPerBatch={16} keyboardShouldPersistTaps="handled"
        style={{ flex: 1, minHeight: 0 }}
        renderItem={({ item }) => (
          <Pressable
            testID={'resource-row-' + item.instance} accessibilityRole="button"
            {...(Platform.OS === 'web' ? { title: item.displayName } : {})}
            onPress={() => onOpen(item.instance)}
            style={({ hovered, pressed, focused }: any) => ({
              flexDirection: 'row', alignItems: 'center', minHeight: touch ? 48 : 43, gap: 9, paddingHorizontal: 4,
              borderBottomWidth: 1, borderColor: c.border, backgroundColor: hovered || pressed || focused ? tones.hover : 'transparent',
            })}
          >
            <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: c.foreground }}>
              {item.displayName}
            </Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 12, fontVariant: ['tabular-nums'] }}>{cacheUsageText(item.usage, zh)}</Text>
            <Icon name="ChevronRight" size={15} color={c.foregroundMuted}/>
          </Pressable>
        )}
        ListEmptyComponent={<Text style={{ fontSize: 13, textAlign: 'center', paddingVertical: 20, color: c.foregroundMuted }}>
          {zh ? '没有匹配的工作区' : 'No matching workspaces'}
        </Text>}
      />
    </View>
  );
}
