import { useContext, useRef, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { FileFilterBoundsContext } from '../file-filter-bounds';
import { useWorkbenchLocale } from '../i18n';
import { Icon } from '../native-components';
import { ComparisonPopover, type PopoverAnchor } from './comparison-popover';
import { LayoutMenuItem, type makeStyles } from './ui';
import { useMenuNavigation } from './use-menu-navigation';

type Props = {
  sha: string;
  isStart: boolean;
  subject: string;
  theme: Parameters<typeof makeStyles>[0];
  styles: ReturnType<typeof makeStyles>;
  onCompare(sha: string, role: 'from' | 'to'): void;
};

function CommitActions({ sha, subject, styles, onCompare, onClose, isStart }: Props & { onClose(): void }) {
  const zh = useWorkbenchLocale() === 'zh-CN';
  const menu = useMenuNavigation(true, onClose, true);
  const choose = (role: 'from' | 'to') => {
    onClose();
    onCompare(role === 'from' && isStart ? '' : sha, role);
  };
  return (
    <View ref={menu} accessibilityRole="menu">
      <Text numberOfLines={2} style={[styles.layoutMenuHint, { paddingHorizontal: 8, paddingVertical: 4 }]}>
        {sha.slice(0, 7)} · {subject}
      </Text>
      <LayoutMenuItem icon={isStart ? "RotateCcw" : "GitBranch"} label={isStart
        ? zh ? '清除比较起点' : 'Clear comparison start'
        : zh ? '设为比较起点' : 'Set comparison start'} styles={styles} onPress={() => choose('from')}/>
      <LayoutMenuItem icon="GitCompare" label={zh ? '与起点比较' : 'Compare with start'} styles={styles} onPress={() => choose('to')}/>
    </View>
  );
}

/** A sibling of the commit selection button. Opening the menu never changes the active diff. */
export function CommitMenu(props: Props) {
  const { theme, styles, isStart } = props;
  const zh = useWorkbenchLocale() === 'zh-CN';
  const label = zh ? '提交比较操作' : 'Commit comparison actions';
  const startLabel = zh ? '比较起点' : 'Comparison start';
  const trigger = useRef<View>(null);
  const panel = useContext(FileFilterBoundsContext);
  const [menu, setMenu] = useState<{ anchor: PopoverAnchor; bounds?: PopoverAnchor }>();
  const close = () => setMenu(undefined);
  const open = () => {
    trigger.current?.measureInWindow((x, y, width, height) => {
      const anchor = { x, y, width, height };
      if (panel?.current?.measureInWindow) {
        panel.current.measureInWindow((x: number, y: number, width: number, height: number) =>
          setMenu({ anchor, bounds: { x, y, width, height } }));
      } else {
        setMenu({ anchor });
      }
    });
  };
  return (
    <>
      <Pressable ref={trigger} accessibilityRole="button" accessibilityLabel={label}
        accessibilityHint={isStart ? startLabel : undefined}
        aria-expanded={!!menu} accessibilityState={{ expanded: !!menu, selected: isStart }}
        {...(Platform.OS === 'web' ? { title: isStart ? startLabel : label, 'aria-haspopup': 'menu' as const } : {})}
        onPress={open}
        style={({ hovered, pressed, focused }: any) => [styles.graphCompareButton,
          (hovered || pressed || focused || menu) && styles.layoutMenuHover, isStart && styles.scopeButtonActive]}>
        {isStart ? <Text testID="graph-comparison-start" numberOfLines={1} style={[styles.scopeButtonText, styles.scopeButtonTextActive]}>
          {zh ? '起点' : 'Start'}
        </Text> : <Icon name="Ellipsis" size={16} color={theme.colors.foregroundMuted}/>}
      </Pressable>
      {menu && (
        <ComparisonPopover
          theme={theme} testID="graph-compare-menu" title={label}
          closeLabel={zh ? '关闭提交比较操作' : 'Close comparison actions'}
          hideHeader anchor={menu.anchor} bounds={menu.bounds} preferredWidth={246} preferredHeight={144} onClose={close}
        >
          <CommitActions {...props} onClose={close}/>
        </ComparisonPopover>
      )}
    </>
  );
}
