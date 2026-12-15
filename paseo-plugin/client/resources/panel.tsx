import { UsagePanel, type UsageProps } from './usage-panel';
import { observerAccent } from '../theme';
import { Pressable, Text, View } from 'react-native';
import type { useCacheManagement } from '../use-cache-management';
import { CacheManagementPanel } from '../components/cache-management';
import { IoActivityPanel } from './io-activity';
import type { useIoActivity } from './use-io-activity';
import type { ResourceTheme } from './ui';
export function ResourcesPanel({
  usage,
  view,
  onView,
  cache,
  io,
  theme,
  width,
}: {
  usage: UsageProps;
  view: 'space' | 'io' | 'usage';
  onView: (view: 'space' | 'io' | 'usage') => void;
  cache: ReturnType<typeof useCacheManagement>;
  io: ReturnType<typeof useIoActivity>;
  theme: ResourceTheme;
  width: number;
}) {
  theme = { ...theme, colors: { ...theme.colors, accent: observerAccent(theme) } };
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <View
        style={{
          flexDirection: 'row',
          paddingHorizontal: 20,
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
          gap: 16,
        }}
      >
        {(
          [
            { id: 'space', label: '空间' },
            { id: 'io', label: 'I/O 活动' },
            { id: 'usage', label: '用量' },
          ] as const
        ).map((item) => (
          <Pressable
            key={item.id}
            accessibilityRole="tab"
            accessibilityState={{ selected: view === item.id }}
            accessibilityLabel={item.label}
            onPress={() => onView(item.id)}
            style={{
              minHeight: 44,
              paddingHorizontal: 6,
              justifyContent: 'center',
              borderBottomWidth: 2,
              borderBottomColor: view === item.id ? theme.colors.accent : 'transparent',
            }}
          >
            <Text
              style={{
                fontSize: 14,
                fontWeight: view === item.id ? '600' : '400',
                color: view === item.id ? theme.colors.foreground : theme.colors.foregroundMuted,
              }}
            >
              {item.label}
            </Text>
          </Pressable>
        ))}
      </View>
      {view === 'usage' ? (
        <UsagePanel {...usage} theme={theme} mobile={width < 640} />
      ) : view === 'space' ? (
        <CacheManagementPanel cache={cache} theme={theme} mobile={width < 640} />
      ) : (
        <IoActivityPanel io={io} theme={theme} mobile={width < 640} />
      )}
    </View>
  );
}
