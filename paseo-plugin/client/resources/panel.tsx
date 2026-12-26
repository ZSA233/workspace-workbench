import { UsagePanel, type UsageProps } from './usage-panel';
import { observerAccent } from '../theme';
import { SectionTabs } from '../components/section-tabs';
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
  theme = { ...theme, colors: { ...theme.colors, accent: observerAccent(theme) } };
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <SectionTabs label="资源视图" colors={theme.colors} value={view} onChange={onView}
        items={[['space','空间'],['io','I/O 活动'],['usage','用量']]}/>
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
