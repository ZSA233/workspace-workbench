import { UsagePanel, type UsageProps } from './usage-panel';
import { observerAccent } from '../theme';
import { SectionTabs } from '../components/section-tabs';
import { useWorkbenchLocale } from '../i18n';
import { View } from 'react-native';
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
  const zh = useWorkbenchLocale() === 'zh-CN';
  theme = { ...theme, colors: { ...theme.colors, accent: observerAccent(theme) } };
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <SectionTabs label={zh ? '资源视图' : 'Resource views'} colors={theme.colors} value={view} onChange={onView}
        items={[['space', zh ? '空间' : 'Space'], ['io', zh ? 'I/O 活动' : 'I/O activity'], ['usage', zh ? '用量' : 'Usage']]}/>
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
