import {
type PluginAgentPanelProps,
type PluginWorkspacePanelProps
} from "@getpaseo/plugin/client";
import { createContext,useContext,useEffect,useLayoutEffect,useRef,useState,type ReactNode } from "react";
import { ActivityIndicator,PanResponder,Platform,Pressable,StyleSheet,Text,View,type ScrollViewProps,type ViewStyle } from "react-native";
import { copy,formatCopyFrom,type WorkbenchCopy } from "../../shared/copy";
import { Icon,ScrollView } from "../native-components";
import { TabStrip } from "./tab-strip";
import { workspaceSignals } from "../workspace-filter";
import { touchInput } from "../input-mode";
import { tabIconGap, tabIconSize, tabLayout } from "../tab-layout";
import { compactRefLabel } from "../repository-reference";
export { compactRefLabel,repositoryBranchLabel,repositoryCurrentRefDetail,repositoryRefMismatch } from "../repository-reference";

import { type ObserverResponse } from "../../shared/observer";
import { anchoredOffset, selectedCommitOffset } from '../graph/continuity';
import { gitBodyPadding, sectionViewportGap, type allocateSections } from '../section-allocation';
import { anchoredRowOffset } from '../change-list-window';
import { GRAPH_BORDER, GRAPH_ROW_HEIGHT, GRAPH_TOP_MARGIN } from "../graph/constants";
import { useWorkbenchCopy } from "../i18n";
import {
MIN_SECTION_HEIGHT,
formatChangeCount,
isTransientIssueCode,
issueDisplayLabel,
sectionAutoMaxHeight,
type Issue,
type ObserverSectionId,
type WorkspaceSummary
} from "../model";
import { observerAccent, workbenchTones } from "../theme";

type PanelProps = PluginWorkspacePanelProps | PluginAgentPanelProps;


// React Native's shared cursor type only exposes `auto` and `pointer`, while
// the web renderer forwards the full CSS cursor value. Keep the native style
// portable and add the vertical resize affordance only where it is supported.
const resizeHandleHeight = 6;
const verticalResizeCursorStyle: ViewStyle | null = Platform.OS === "web"
  ? ({ cursor: "ns-resize" } as unknown as ViewStyle)
  : null;
export const stableScrollbarStyle = Platform.OS === "web" ? { scrollbarGutter: "stable" } as unknown as ViewStyle : null;
export function resultOf<T>(response: ObserverResponse | undefined): T | null {
  if (!response?.ok) return null;
  return response.result as T;
}

export function queryErrorMessage(error: unknown, strings: WorkbenchCopy = copy): string | null {
  if (!error) return null;
  return error instanceof Error ? error.message : strings.text_fb36ad230f;
}

export function responseErrorCode(response: ObserverResponse | undefined): string | null {
  return response && !response.ok ? response.error?.code || null : null;
}

export function isRecoverableObserverFailure(response: ObserverResponse | undefined, error: unknown): boolean {
  const code = responseErrorCode(response);
  if (code) return isTransientIssueCode(code);
  return Boolean(error);
}

export function workspaceIdFromProps(props: PanelProps): string {
  return typeof props.workspaceId === "string" ? props.workspaceId : "";
}

export function statusColor(status: string, theme: PanelProps["theme"]): string {
  if (["approved", "completed"].includes(status)) {
    return theme.colors.statusSuccess;
  }
  if (["reviewing", "queued", "fixing"].includes(status)) {
    return observerAccent(theme);
  }
  if (["ready_for_review", "changes_requested", "stopping", "limit_reached"].includes(status)) {
    return theme.colors.statusWarning;
  }
  if (["blocked", "failed"].includes(status)) {
    return theme.colors.statusDanger;
  }
  if (["waiting_execution", "stopped"].includes(status)) {
    return theme.colors.foregroundMuted;
  }
  if (["dirty", "needs-review", "diverged", "modified", "stale"].includes(status)) {
    return theme.colors.statusWarning;
  }
  if (["missing", "error", "unknown", "invalid", "record_invalid", "create_failed"].includes(status)) {
    return theme.colors.statusDanger;
  }
  if (["already-contained", "fast-forward-candidate", "clean"].includes(status)) {
    return theme.colors.statusSuccess;
  }
  return observerAccent(theme);
}

export function fileColor(status: string, theme: PanelProps["theme"]): string {
  if (status === "A") return theme.colors.statusSuccess;
  if (status === "D") return theme.colors.statusDanger;
  if (status === "R") return observerAccent(theme);
  return theme.colors.statusWarning;
}

export function relationLabel(relation: string, strings: WorkbenchCopy = copy): string {
  const labels: Record<string, string> = {
    "fast-forward-candidate": strings.text_f7e720248d,
    "already-contained": strings.text_ee5b0077ae,
    diverged: strings.text_da56864458,
    unknown: strings.text_27b5842c97,
  };
  return labels[relation] || relation;
}

export function workspaceClaim(workspace: WorkspaceSummary): string {
  if (workspace.claim?.agent) return `claim agent:${workspace.claim.agent}`;
  if (workspace.claim?.owner) return `claim ${workspace.claim.owner}`;
  if (workspace.claim?.label) return `claim ${workspace.claim.label}`;
  return "";
}

export function isMainWorkspace(workspace: WorkspaceSummary | undefined): boolean {
  return Boolean(workspace && (workspace.kind === "live" || workspace.managed === false));
}

export function workspaceDisplayName(workspace: WorkspaceSummary | undefined, strings: WorkbenchCopy = copy): string {
  if (!workspace) return strings.text_c7ae08f54c;
  return workspace.displayName || workspace.id;
}

export function workspaceMeta(workspace: WorkspaceSummary, strings: WorkbenchCopy = copy) {
  const parts = workspaceSignals(workspace, strings);
  const branch = workspace.workspaceBranchLabel;
  const ref = workspace.currentRefState === "uniform" ? workspace.currentRef : null;
  const managed = !isMainWorkspace(workspace);
  const count = repositoryCountLabel(workspace.repositoryCount, strings);
  if (managed && workspace.repositoryCount > 1) parts.push(count);
  // Keep the actual checkout visible first. Even a ref with the same prefix
  // can differ from the registered branch. Retain both full names on hover.
  const changed = managed && ref && ref !== branch && !workspace.currentRefRegistered;
  const detail = [...parts];
  if (changed) {
    parts.push(`${strings.workspaceCurrentBranch} ${compactRefLabel(ref)}`);
    detail.push(`${strings.workspaceCurrentBranch} ${ref}`);
  }
  if (branch) {
    if (!changed) parts.push(`${strings.workspaceBranchLabel} ${compactRefLabel(branch)}`);
    detail.push(`${strings.workspaceBranchLabel} ${branch}`);
  }
  const claim = managed && workspaceClaim(workspace);
  if (claim) { parts.push(claim); detail.push(claim); }
  return { label: parts.join(" · ") || count, title: detail.join(" · ") || count };
}

export function repositoryCountLabel(count: number, strings: WorkbenchCopy = copy): string {
  return formatCopyFrom(strings, "repoCountLabel", [count]);
}

export function fileCountLabel(count: number, strings: WorkbenchCopy = copy): string {
  return formatCopyFrom(strings, "fileCountLabel", [count]);
}

export function issueLabel(issue: Issue, strings: WorkbenchCopy = copy): string {
  return issueDisplayLabel(issue.code, strings);
}

export function issueDetail(issue: Issue): string {
  return `${issue.message}${issue.path ? ` · ${issue.path}` : ""}`;
}

export function visibleIssues(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((issue) => {
    if (isTransientIssueCode(issue.code) || issue.code === "workspace_dirty" || issue.code === "unpushed") return false;
    const key = `${issue.code}:${issue.path || ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function queryFailureForDisplay(
  snapshot: { response: ObserverResponse | undefined; failed: boolean; failureAgeMs?: number | null },
  response: ObserverResponse | undefined,
  error: unknown,
  strings: WorkbenchCopy = copy,
): string | null {
  if (response && !response.ok) {
    const code = response.error?.code || "";
    if (isTransientIssueCode(code)) {
      return null;
    }
    return response.error?.message || issueDisplayLabel(code, strings);
  }
  if (response?.ok && response.result && typeof response.result === "object") {
    const observation = (response.result as { observation?: { cacheState?: unknown } }).observation;
    if (typeof observation?.cacheState === "string") return null;
  }
  if (snapshot.response) return null;
  if (error || snapshot.failed) return null;
  return null;
}

export function LayoutMenuItem({
  icon,
  expanded,
  label,
  onPress,
  disabled = false,
  styles,
}: {
  icon?: string;
  expanded?: boolean;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} accessibilityState={{ disabled, expanded }} onPress={onPress}
      aria-expanded={expanded}
      style={({hovered,pressed,focused}:any)=>[styles.layoutMenuItem,(hovered||pressed||focused)&&styles.layoutMenuHover,disabled&&{opacity:0.5}]}>
      {icon?<Icon name={icon} size={16} color={styles.layoutMenuHint.color}/>:null}
      <Text style={[styles.layoutMenuItemText,{flex:1}]}>{label}</Text>
      {expanded!==undefined?<Icon name={expanded?'ChevronUp':'ChevronDown'} size={13} color={styles.layoutMenuHint.color}/>:null}
    </Pressable>
  );
}

export function InlineRefresh({
  visible,
  theme,
  styles,
}: {
  visible: boolean;
  theme: PanelProps["theme"];
  styles: ReturnType<typeof makeStyles>;
}) {
  const copy = useWorkbenchCopy();
  if (!visible) return null;
  return <ActivityIndicator accessibilityLabel={copy.text_21eaf73725} color={observerAccent(theme)} size="small" style={styles.inlineRefresh} />;
}

export function SectionDisclosureButton({
  children,
  expanded,
  label,
  onLongPress,
  onPress,
  theme,
  styles,
}: {
  children?: ReactNode;
  expanded: boolean;
  label: string;
  onLongPress: () => void;
  onPress: () => void;
  theme: PanelProps["theme"];
  styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      aria-expanded={expanded}
      onLongPress={onLongPress}
      onPress={onPress}
      style={({ hovered, pressed, focused }: any) => [styles.sectionDisclosureButton, (hovered || pressed || focused) && styles.rowHover]}
    >
      <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={14} color={observerAccent(theme)} />
      <Text numberOfLines={1} style={styles.sectionTitle}>{label}</Text>
      {children}
    </Pressable>
  );
}

export const SectionAllocationContext = createContext<ReturnType<typeof allocateSections> & {
  dragging: boolean;
  begin(id: ObserverSectionId): boolean;
  move(dy: number): void;
  finish(dy: number): void;
  cancel(): void;
  measureContent?(id: ObserverSectionId, height: number): void;
} | null>(null);

export function SectionViewport({
  fill,
  scrollAnchor,
  initialOffset = 0,
  selectedCommit,
  onScroll,
  id,
  availableHeight,
  theme,
  styles,
  children,
}: {
  fill?: boolean;
  initialOffset?: number;
  selectedCommit?: string;
  scrollAnchor?: { identity: string; keys: string[]; rowHeight: number; offsets?: number[] };
  onScroll?: ScrollViewProps["onScroll"];
  id: ObserverSectionId;
  availableHeight: number;
  theme: PanelProps["theme"];
  styles: ReturnType<typeof makeStyles>;
  children: ReactNode;
}) {
  const copy = useWorkbenchCopy();
  const allocation = useContext(SectionAllocationContext);
  const scrollRef = useRef<import('react-native').ScrollView>(null);
  const scrollOffset = useRef(initialOffset);
  const previousAnchor = useRef(scrollAnchor);
  useLayoutEffect(() => {
    const before = previousAnchor.current;
    previousAnchor.current = scrollAnchor;
    if (!scrollAnchor || !before) return;
    const offset = before.identity !== scrollAnchor.identity ? 0 : before.offsets && scrollAnchor.offsets
      ? anchoredRowOffset(before.keys,before.offsets,scrollAnchor.keys,scrollAnchor.offsets,scrollOffset.current)
      : anchoredOffset(before.keys, scrollAnchor.keys, scrollOffset.current, scrollAnchor.rowHeight);
    scrollOffset.current = offset;
    scrollRef.current?.scrollTo({ y: offset, animated: false });
  }, [scrollAnchor]);
  const [contentHeight, setContentHeight] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const latest = useRef(allocation);
  latest.current = allocation;
  const active = useRef(false);
  const responder = useRef<ReturnType<typeof PanResponder.create> | null>(null);
  if (!responder.current) responder.current = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onStartShouldSetPanResponderCapture: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => { active.current = latest.current?.begin(id) || false; },
    onPanResponderMove: (_, gesture) => { if (active.current) latest.current?.move(gesture.dy); },
    onPanResponderRelease: (_, gesture) => { if (active.current) latest.current?.finish(gesture.dy); active.current = false; },
    onPanResponderTerminate: () => { if (active.current) latest.current?.cancel(); active.current = false; },
  });
  useEffect(() => () => { if (active.current) latest.current?.cancel(); }, []);
  const dragging = Boolean(allocation?.dragging);
  const resizable = !fill && Boolean(allocation?.resizeLimits[id]);
  const height = fill ? availableHeight : allocation?.sizes[id];
  const graphWindow = useRef<{ commit: string; height: number } | null>(null);
  useLayoutEffect(() => {
    if (dragging) return;
    if (!selectedCommit || !scrollAnchor || !height) {
      graphWindow.current = null;
      return;
    }
    const previous = graphWindow.current;
    const visible = height - (resizable ? resizeHandleHeight : 0);
    graphWindow.current = { commit: selectedCommit, height: visible };
    const offset = selectedCommitOffset(
      scrollAnchor.keys.indexOf(selectedCommit), scrollOffset.current, visible,
      previous?.commit === selectedCommit ? previous.height : undefined,
    );
    if (scrollOffset.current === offset) return;
    scrollOffset.current = offset;
    scrollRef.current?.scrollTo({ y: offset, animated: false });
  }, [selectedCommit, scrollAnchor, height, resizable, dragging]);

  const boundedStyle = height === undefined
    ? { maxHeight: sectionAutoMaxHeight(id, availableHeight, id === "changes"), minHeight: MIN_SECTION_HEIGHT }
    : { height, minHeight: 0, maxHeight: height };
  return (
    <View style={styles.sectionViewportFrame}>
      <ScrollView
        testID={fill ? undefined : `workbench-section-${id}`}
        ref={scrollRef}
        onScroll={event => {
          // RN Web can deliver a final throttled event after a fold.
          // The detached element reports zero for both height and offset.
          if (!scrollRef.current || event.nativeEvent.layoutMeasurement.height <= 0) return;
          scrollOffset.current = event.nativeEvent.contentOffset.y;
          onScroll?.(event);
        }}
        scrollEventThrottle={32}
        nestedScrollEnabled
        scrollEnabled={!dragging}
        onContentSizeChange={(_, height) => { setContentHeight(height); if(!fill) allocation?.measureContent?.(id, height + (resizable ? resizeHandleHeight : 0)); }}
        onLayout={(event) => {
          const height = event.nativeEvent.layout.height;
          setViewportHeight(height);
        }}
        contentContainerStyle={[styles.sectionViewportContent, !resizable && styles.sectionViewportContentNoResize]}
        showsVerticalScrollIndicator={contentHeight > viewportHeight + 1}
        style={[styles.sectionViewport, boundedStyle, stableScrollbarStyle, scrollAnchor && Platform.OS === "web" ? { overflowAnchor: "none" } as unknown as ViewStyle : null]}
      >
        {children}
      </ScrollView>
      {resizable ? (
        <View
          {...responder.current.panHandlers}
          accessibilityLabel={formatCopyFrom(copy, "text_39e5b16a6b", [id])}
          accessibilityRole="button"
          hitSlop={{ bottom: 10, top: 10 }}
          style={[styles.sectionResizeHandle, verticalResizeCursorStyle]}
        >
          <View style={[styles.sectionResizeGrip,dragging&&{backgroundColor:observerAccent(theme),opacity:1}]}/>
        </View>
      ) : null}
    </View>
  );
}

export function ChangeCounts({
  additions,
  deletions,
  fileCount,
  prefix,
  styles,
}: {
  additions: number | null | undefined;
  deletions: number | null | undefined;
  fileCount?: number;
  prefix?: string;
  styles: ReturnType<typeof makeStyles>;
}) {
  const copy = useWorkbenchCopy();
  if (fileCount === 0) return null;
  const showCounts = fileCount === undefined || typeof additions === "number" || typeof deletions === "number";
  return (
    <Text style={styles.changeCounts}>
      {prefix ? <Text style={styles.changePrefix}>{prefix} </Text> : null}
      {showCounts ? (
        <>
          <Text style={styles.additionCount}>+{formatChangeCount(additions)}</Text>
          <Text style={styles.changeSeparator}> </Text>
          <Text style={styles.deletionCount}>−{formatChangeCount(deletions)}</Text>
        </>
      ) : (
        <Text style={styles.changePrefix}>{fileCountLabel(fileCount || 0, copy)}</Text>
      )}
    </Text>
  );
}

type WebTabLabel = { getBoundingClientRect(): { width: number } };
type TabItem = { icon: string; active: boolean; label: string; shortLabel?: string; onPress(): void };

export function WorkbenchTabs({ items, width, compact, roomy, narrow, theme, styles }: {
  items: TabItem[]; width: number; compact: boolean; roomy: boolean; narrow: boolean;
  theme: PanelProps["theme"]; styles: ReturnType<typeof makeStyles>;
}) {
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const tabs = items.map(item => {
    const text = narrow && item.shortLabel || item.label;
    return { ...item, text, key: (narrow ? 12 : styles.tabText.fontSize) + ':' + text };
  });
  // Measure new labels together before the first web paint. onLayout still
  // handles native text metrics and subsequent font / accessibility changes.
  const labels = useRef(new Map<string, WebTabLabel>());
  useLayoutEffect(() => {
    if (!width || !labels.current.size) return;
    const measured: Record<string, number> = {};
    for (const [key, node] of labels.current) {
      const size = Math.ceil(node.getBoundingClientRect?.().width ?? 0);
      if (size > 0) measured[key] = size;
    }
    if (Object.keys(measured).length) setSizes(old => ({ ...old, ...measured }));
  });
  const { showIcons, pad, gap } = tabLayout(width, tabs.map(item => sizes[item.key] ?? 0), compact, roomy, narrow);
  const copy = useWorkbenchCopy();
  return <TabStrip label={copy.text_6cea90adcf} testID="workbench-tabs" style={styles.tabsScroll}
    contentStyle={[styles.tabs, { gap }]}
    itemStyle={(active, highlighted, focused) => [styles.tabButton, active && styles.tabButtonActive,
      { flexDirection: 'row', alignItems: 'center', gap: tabIconGap, paddingHorizontal: pad },
      !active && (highlighted || focused) && styles.rowHover]}
    items={tabs.map(({ icon, active, label, text, key, onPress }) => ({
      id: icon, active, label, onPress,
      content: <>
        {showIcons && <Icon name={icon} size={tabIconSize} color={active ? observerAccent(theme) : theme.colors.foregroundMuted}/>}
        <Text key={key} numberOfLines={1} ref={Platform.OS === 'web' && !sizes[key] ? node => {
          if (node) labels.current.set(key, node as unknown as WebTabLabel);
          else labels.current.delete(key);
        } : undefined} onLayout={event => {
          const size = Math.ceil(event.nativeEvent.layout.width);
          if (size > 0) setSizes(old => old[key] === size ? old : { ...old, [key]: size });
        }} style={[styles.tabText, { flexShrink: 0 }, narrow && { fontSize: 12 }, active && styles.tabTextActive]}>{text}</Text>
      </>,
    }))} />;
}

export function MiniTag({ label, color, styles }: { label: string; color: string; styles: ReturnType<typeof makeStyles> }) {
  return <View style={[styles.miniTag, { borderColor: color }]}><Text style={[styles.miniTagText, { color }]}>{label}</Text></View>;
}

export function SmallToggle({ label, active, onPress, theme, styles }: { label: string; active: boolean; onPress: () => void; theme: PanelProps["theme"]; styles: ReturnType<typeof makeStyles> }) {
  const accent = observerAccent(theme);
  return <Pressable accessibilityRole="button" accessibilityState={{ selected: active }} onPress={onPress} style={[styles.smallToggle, active && { backgroundColor: accent, borderColor: accent }]}><Text style={[styles.smallToggleText, active && { color: theme.colors.accentForeground }]}>{label}</Text></Pressable>;
}

export function ScopeButton({ label, active, onPress, styles }: { label: string; active: boolean; onPress: () => void; styles: ReturnType<typeof makeStyles> }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: active }} onPress={onPress} aria-pressed={active} style={({ hovered, pressed, focused }: any) => [
      styles.scopeButton, (hovered || pressed || focused) && styles.rowHover, active && styles.scopeButtonActive,
    ]}>
      <Text style={[styles.scopeButtonText, active && styles.scopeButtonTextActive]}>{label}</Text>
    </Pressable>
  );
}

export function StatusPill({ status, label, theme, styles }: { status: string; label?: string; theme: PanelProps["theme"]; styles: ReturnType<typeof makeStyles> }) {
  const color = statusColor(status, theme);
  return <View style={[styles.statusPill, { borderColor: color }]}><Text style={[styles.statusPillText, { color }]}>{label || status}</Text></View>;
}

export function makeStyles(theme: PanelProps["theme"], compact: boolean, roomy = false) {
  const accent = observerAccent(theme);
  const tones = workbenchTones(theme.colors);
  const touch = touchInput();
  // Keep the name and its secondary line mounted at their final height,
  // including during session restoration. The picker starts below the border.
  const selectorContentHeight = touch ? 44 : 38;
  const selectorPadding = 4;
  const selectorHeight = selectorContentHeight + 2 * selectorPadding + 1;
  return StyleSheet.create({
    screen: { backgroundColor: theme.colors.surface0, flex: 1 },
    panelHeader: { alignItems: "center", backgroundColor: theme.colors.surface1, borderBottomColor: theme.colors.border, borderBottomWidth: 1, flexDirection: "row", justifyContent: "space-between", minHeight: 58, paddingHorizontal: compact ? 13 : 15 },
    panelHeaderActions: { alignItems: "center", flexDirection: "row", gap: 5 },
    panelTitleGroup: { alignItems: "center", flexDirection: "row", gap: 8, minWidth: 0 },
    pluginIcon: { alignItems: "center", backgroundColor: theme.colors.surface2, borderRadius: 6, height: 22, justifyContent: "center", width: 22 },
    panelTitle: { color: theme.colors.foreground, fontSize: 14, fontWeight: "500" },
    readOnlyText: { color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "500" },
    layoutMenuButton: { alignItems: "center", borderRadius: 5, height: 26, justifyContent: "center", width: 28 },
    layoutMenuButtonText: { color: theme.colors.foregroundMuted, fontSize: 18, lineHeight: 18, marginTop: -4 },
    layoutMenuContent: { gap: 6, padding: 2 },
    layoutMenuHint: { color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15, marginBottom: 3 },
    layoutMenuItem: { flexDirection: "row", alignItems: "center", gap: 11, borderRadius: 5, minHeight: touch ? 44 : 34, paddingHorizontal: 11, paddingVertical: 6 },
    layoutMenuHover: { backgroundColor: tones.hover },
    layoutMenuDivider: { height: 1, marginVertical: 6, marginHorizontal: 4, backgroundColor: theme.colors.border },
    layoutMenuItemText: { color: theme.colors.foreground, fontSize: 13, lineHeight: 19 },
    layoutMenuCancel: { alignItems: "center", minHeight: 30, justifyContent: "center", marginTop: 2 },
    layoutMenuCancelText: { color: theme.colors.foregroundMuted, fontSize: 11 },
    selector: { flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 8, height: selectorHeight,
      paddingHorizontal: 16, paddingVertical: selectorPadding, backgroundColor: theme.colors.surface1,
      borderBottomColor: theme.colors.border, borderBottomWidth: 1 },
    selectorButton: { flex: 1, minWidth: 0, height: selectorContentHeight, justifyContent: "center", borderRadius: 4 },
    selectorValueRow: { alignItems: "center", flexDirection: "row", gap: 6 },
    selectorValue: { color: theme.colors.foreground, fontSize: compact ? 15 : roomy ? 17 : 16, fontWeight: "600", lineHeight: 21, flexShrink: 1 },
    selectorMeta: { color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15, marginTop: 2 },
    selectorFailure: { color: theme.colors.statusWarning },
    selectorOverlay: { position: "absolute", top: selectorHeight, bottom: 0, left: 0, right: 0, zIndex: 80, elevation: 15,
      paddingHorizontal: 6, paddingBottom: 8, alignItems: "flex-start" },
    selectorExpanded: { width: "100%", maxWidth: 590, maxHeight: "100%", minHeight: 0, flexShrink: 1,
      padding: 9, paddingBottom: 6, backgroundColor: theme.colors.surface1, borderColor: tones.line, borderWidth: 1,
      borderRadius: 9, elevation: 9,
      ...(Platform.OS === "web" ? {boxShadow:"0 6px 20px rgba(0,0,0,0.18)"} : {}) },
    filterRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    filterButton: { alignItems: "center", minHeight: touch ? 40 : 27, borderColor: tones.line, borderRadius: 5, borderWidth: 1, flexDirection: "row", gap: 4, paddingHorizontal: 7, paddingVertical: 4 },
    filterButtonActive: { backgroundColor: tones.selected, borderColor: accent },
    filterButtonText: { color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "500" },
    filterButtonTextActive: { color: accent },
    filterCount: { color: theme.colors.foregroundMuted, fontVariant: ["tabular-nums"], fontSize: 11 },
    filterCountActive: { color: accent },
    selectorListHeader: { alignItems: "center", flexDirection: "row", gap: 9, marginTop: 6, paddingBottom: 6 },
    selectorListLabel: { color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "500" },
    selectorListCount: { color: theme.colors.foregroundMuted, fontVariant: ["tabular-nums"], fontSize: 12 },
    workspaceOptionList: { flexGrow: 0, flexShrink: 1, maxHeight: 320, minHeight: 0 },
    workspaceOption: { alignItems: "center", borderTopColor: tones.line, borderTopWidth: 1, borderLeftWidth: 2, borderLeftColor: "transparent", flexDirection: "row", gap: 7, minHeight: 42, paddingHorizontal: 6, paddingVertical: 4 },
    workspaceOptionActive: { backgroundColor: tones.selected, borderLeftColor: accent, borderRadius: 4 },
    workspaceStatusDot: { borderRadius: 4, height: 7, width: 7 },
    workspaceOptionCopy: { flex: 1, minWidth: 0 },
    workspaceOptionTitle: { color: theme.colors.foreground, fontSize: 13, lineHeight: 17, fontWeight: "500" },
    workspaceOptionMeta: { color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15, marginTop: 1 },
    workspaceOptionState: { flexShrink: 1, fontSize: 11, maxWidth: compact ? 82 : 110 },
    workspaceOptionActions: { alignItems: "center", flexDirection: "row", flexShrink: 0, gap: 2 },
    workspaceOptionAction: { alignItems: "center", borderRadius: 5, height: touch ? 38 : 29, justifyContent: "center", width: touch ? 38 : 29 },
    workspaceOptionActionText: { color: theme.colors.foregroundMuted, fontFamily: "monospace", fontSize: 12, fontWeight: "700" },
    tabsScroll: { alignSelf: "stretch", backgroundColor: theme.colors.surface1, borderBottomColor: theme.colors.border, borderBottomWidth: 1, flexGrow: 0, flexShrink: 0 },
    tabs: { flexDirection: "row", flexGrow: 0, flexShrink: 0, minWidth: compact ? "100%" : undefined, justifyContent: compact ? "space-between" : "flex-start", paddingHorizontal: compact ? 7 : 10 },
    tabButton: { borderBottomColor: "transparent", borderBottomWidth: 2, flexShrink: 0, minHeight: compact || Platform.OS !== "web" ? 44 : roomy ? 45 : 42, justifyContent: "center" },
    tabButtonActive: { borderBottomColor: accent },
    tabText: { color: theme.colors.foreground, opacity: 0.78, fontSize: compact ? 13 : roomy ? 15 : 14, fontWeight: "500" },
    tabTextActive: { color: theme.colors.foreground, opacity: 1, fontWeight: "600" },
    bodyShell: { backgroundColor: theme.colors.surface0, flex: 1, minHeight: 0, position: "relative" },
    body: { backgroundColor: theme.colors.surface0, flex: 1 },
    bodyContent: { gap: 8, paddingHorizontal: 16, ...gitBodyPadding },
    warningCard: { backgroundColor: theme.colors.surface1, borderColor: theme.colors.statusWarning, borderRadius: 7, borderWidth: 1, padding: 9 },
    warningTitle: { color: theme.colors.statusWarning, fontSize: 12, fontWeight: "700" },
    warningText: { color: theme.colors.statusWarning, fontSize: 11, lineHeight: 15, marginTop: 4 },
    deletionModalContent: { alignSelf: "center", flexGrow: 0, flexShrink: 1, maxHeight: 560, maxWidth: 560, minHeight: 0, width: "100%" },
    deletionModalBody: { gap: 8, minHeight: 0, padding: 12 },
    deletionModalTitle: { color: theme.colors.foreground, fontSize: 14, fontWeight: "700" },
    deletionModalText: { color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16 },
    deletionModalSection: { backgroundColor: theme.colors.surface2, borderColor: theme.colors.border, borderRadius: 6, borderWidth: 1, gap: 4, padding: 8 },
    deletionModalSectionTitle: { color: theme.colors.foreground, fontSize: 11, fontWeight: "700" },
    deletionModalRow: { alignItems: "flex-start", flexDirection: "row", gap: 6 },
    deletionModalBullet: { color: theme.colors.foregroundMuted, fontSize: 11, width: 10 },
    deletionModalRowText: { color: theme.colors.foregroundMuted, flex: 1, fontSize: 10, lineHeight: 14 },
    deletionModalDanger: { color: theme.colors.statusDanger, fontSize: 11, lineHeight: 16 },
    deletionModalActions: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 6, justifyContent: "flex-end" },
    staleNotice: { color: theme.colors.foregroundMuted, fontSize: 10, lineHeight: 14, marginTop: 4 },
    repositoryIssueDetail: { color: theme.colors.foregroundMuted, fontFamily: "monospace", fontSize: 9, lineHeight: 13, marginTop: 3 },
    executionStatusText: { color: theme.colors.foregroundMuted, fontSize: 10, fontWeight: "700" },
    toolchainNotice: { backgroundColor: theme.colors.surface1, borderColor: theme.colors.statusWarning, borderRadius: 6, borderWidth: 1, padding: 8 },
    toolchainTitle: { color: theme.colors.statusWarning, flex: 1, fontSize: 11, fontWeight: "700" },
    toolchainCount: { color: theme.colors.foregroundMuted, fontFamily: "monospace", fontSize: 10 },
    toolchainText: { color: theme.colors.foregroundMuted, fontSize: 10, lineHeight: 14, marginTop: 3 },
    section: { marginTop: 0 },
    sectionHeader: { alignItems: "center", flexDirection: "row", gap: 4, justifyContent: "space-between", minHeight: Platform.OS === "web" ? 34 : 38, backgroundColor: theme.colors.surface1, paddingHorizontal: 6, borderRadius: 4 },
    sectionHeaderRight: { alignItems: "center", flexDirection: "row", gap: 6 },
    sectionDisclosureButton: { alignItems: "center", alignSelf: "stretch", borderRadius: 4, flex: 1, flexDirection: "row", gap: 4, minWidth: 0, minHeight: touch ? 42 : 32 },
    sectionTitleRow: { alignItems: "center", flex: 1, flexDirection: "row", gap: 6, minWidth: 0 },
    inlineRefresh: { flexShrink: 0, height: 14, width: 14 },
    sectionTitle: { color: theme.colors.foreground, flex: 1, fontSize: compact ? 13 : 15, fontWeight: "600", minWidth: 0 },
    sectionCount: { color: theme.colors.foreground, fontSize: 12, fontVariant: ["tabular-nums"], backgroundColor: theme.colors.surface2, minWidth: 21, borderRadius: 4, paddingHorizontal: 5, textAlign: "center", lineHeight: 20 },
    repositoryList: { marginTop: 4 },
    repositoryRow: { alignItems: "center", borderBottomColor: tones.line, borderBottomWidth: 1, flexDirection: "row", gap: compact ? 7 : 11, minHeight: 34, paddingHorizontal: compact ? 6 : 14, paddingVertical: 5 },
    repositoryRowActive: { backgroundColor: tones.selected, borderRadius: 4 },
    rowHover: { backgroundColor: tones.hover },
    repositoryDot: { borderRadius: 4, height: 7, width: 7 },
    repositoryCopy: { flex: 1, minWidth: 0 },
    repositoryLineRow: { alignItems: "center", flexDirection: "row", gap: 8, minWidth: 0 },
    repositoryName: { color: theme.colors.foreground, width: compact ? "37%" : "32%", fontSize: compact ? 13 : 14, fontWeight: "500" },
    repositoryLine: { color: theme.colors.foreground, flexShrink: 1, fontFamily: "monospace", fontSize: 12 },
    repositoryBranch: { color: theme.colors.foregroundMuted, flex: 1, flexShrink: 1, fontFamily: "monospace", fontSize: compact ? 11 : 13, minWidth: 0 },
    repositoryMeta: { color: theme.colors.foregroundMuted, fontSize: 10, marginTop: 1 },
    repositoryMetrics: { alignItems: "flex-end", minWidth: compact ? 0 : 94 },
    repositoryIssueMark: { color: theme.colors.statusWarning, fontFamily: "monospace", fontSize: 12, fontWeight: "700", width: 10 },
    repositoryDelta: { color: theme.colors.foregroundMuted, fontFamily: "monospace", fontSize: 11, textAlign: "right" },
    changeCounts: { color: theme.colors.foregroundMuted, fontFamily: "monospace", fontSize: 11, textAlign: "right" },
    changePrefix: { color: theme.colors.statusWarning },
    additionCount: { color: theme.colors.statusSuccess },
    deletionCount: { color: theme.colors.statusDanger },
    changeSeparator: { color: theme.colors.foregroundMuted },
    repositoryDetail: { borderTopColor: theme.colors.border, borderTopWidth: 1, marginTop: 10, paddingTop: 0 },
    repositoryDisclosure: { backgroundColor: theme.colors.surface2, borderRadius: 5, marginTop: 6, paddingHorizontal: 7, paddingVertical: 5 },
    repositoryDisclosureBranch: { color: theme.colors.foreground, fontFamily: "monospace", fontSize: 10, lineHeight: 14 },
    repositoryDisclosureMeta: { color: theme.colors.foregroundMuted, fontFamily: "monospace", fontSize: 9, lineHeight: 13, marginTop: 2 },
    createModalContent: { alignSelf: "center", flexGrow: 0, flexShrink: 1, maxWidth: 560, minHeight: 0, width: "100%" },
    createModalBody: { gap: 8, minHeight: 0, padding: 12 },
    createRepositoryList: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
    createResizeHandle: { alignItems: "center", backgroundColor: theme.colors.surface2, borderColor: theme.colors.border, borderRadius: 3, borderWidth: 1, height: 6, justifyContent: "center", marginVertical: 1, width: "100%" },
    sectionViewportFrame: { flexShrink: 1, marginTop: sectionViewportGap, minHeight: 0, position: "relative" },
    sectionViewport: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
    sectionViewportContent: { paddingBottom: resizeHandleHeight },
    sectionViewportContentNoResize: { paddingBottom: 0 },
    sectionResizeHandle: { alignItems: "center", backgroundColor: theme.colors.surface0, bottom: 0, elevation: 4, height: resizeHandleHeight, justifyContent: "center", left: 0, position: "absolute", right: 0, zIndex: 3 },
    sectionResizeGrip: { height: 3, width: 28, borderRadius: 2, backgroundColor: theme.colors.foregroundMuted, opacity: 0.32 },
    statusPill: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 7, paddingVertical: 3 },
    statusPillText: { fontSize: 10, fontWeight: "700" },
    graphSection: { marginTop: 10, position: "relative" },
    graphHeaderActions: { alignItems: "center", flexDirection: "row", flexShrink: 0, gap: 5 },
    changeScopeRow: { alignItems: "center", flexDirection: "row", gap: 2 },
    graphScope: { color: theme.colors.foregroundMuted, fontFamily: "monospace", fontSize: 9 },
    scopeButton: { justifyContent: "center", minHeight: touch ? 38 : 26, borderRadius: 5, paddingHorizontal: 7, paddingVertical: 3 },
    scopeButtonActive: { backgroundColor: tones.selected },
    scopeButtonText: { color: theme.colors.foregroundMuted, fontSize: 11 },
    scopeButtonTextActive: { color: accent, fontWeight: "600" },
    graphSurface: { backgroundColor: theme.colors.surface0, borderColor: tones.line, borderRadius: 4, borderWidth: GRAPH_BORDER, marginTop: GRAPH_TOP_MARGIN, overflow: "hidden", position: "relative" },
    graphRows: { position: "relative" },
    graphCanvas: { left: 0, position: "absolute", top: 0 },
    graphRow: { alignItems: "center", borderBottomColor: tones.line, borderBottomWidth: 1, flexDirection: "row", height: GRAPH_ROW_HEIGHT },
    graphRowHover: { backgroundColor: tones.hover },
    graphRowActive: { backgroundColor: tones.selected },
    graphWorktreeRow: { backgroundColor: `${theme.colors.statusWarning}0b` },
    graphCommitButton: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', alignSelf: 'stretch' },
    graphCompareButton: { width: touch ? 38 : 28, height: GRAPH_ROW_HEIGHT - 2, justifyContent: 'center', alignItems: 'center', borderRadius: 5 },
    graphRowCopy: { alignItems: "center", flex: 1, flexDirection: "row", gap: 5, minWidth: 0, paddingRight: 6 },
    graphSubject: { color: theme.colors.foreground, flex: 1, fontSize: compact ? 12 : 13 },
    graphFacts: { display: roomy ? "flex" : "none", alignItems: "center", flexDirection: "row", gap: 12, marginHorizontal: 8 },
    graphFact: { color: theme.colors.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] },
    graphSha: { color: theme.colors.foregroundMuted, fontFamily: "monospace", fontSize: compact ? 11 : 12, fontVariant: ["tabular-nums"] },
    graphWorktreeLabel: { color: theme.colors.statusWarning, fontFamily: "monospace", fontSize: 11, fontWeight: "700" },
    graphVertical: { position: "absolute", width: 1 },
    graphHorizontal: { height: 1, position: "absolute" },
    graphDot: { borderRadius: 5, borderWidth: 2, height: 10, position: "absolute", width: 10 },
    graphDotBase: { borderWidth: 1 },
    graphCommitDetail: { backgroundColor: theme.colors.surface2, borderColor: theme.colors.border, borderRadius: 6, borderWidth: 1, gap: 2, marginBottom: 6, padding: 8 },
    graphCommitDetailCompact: { marginBottom: 0 },
    graphDetailsPanel: { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border, borderRadius: 6, borderWidth: 1, marginTop: 6, maxHeight: 220, overflow: "hidden" },
    graphDetailsHeader: { alignItems: "center", backgroundColor: theme.colors.surface2, borderBottomColor: theme.colors.border, borderBottomWidth: 1, flexDirection: "row", gap: 6, justifyContent: "space-between", minHeight: 28, paddingHorizontal: 8, paddingVertical: 4 },
    graphDetailsHeaderTitle: { color: theme.colors.foreground, flex: 1, fontSize: 10, fontWeight: "700", minWidth: 0 },
    graphDetailsHeaderMeta: { color: theme.colors.foregroundMuted, fontFamily: "monospace", fontSize: 9, flexShrink: 0 },
    graphDetailsScroll: { flexShrink: 1, maxHeight: 190, minHeight: 0 },
    graphDetailsContent: { padding: 6 },
    graphCommitDetailTitleRow: { alignItems: "flex-start", flexDirection: "row", gap: 6 },
    graphCommitDetailTitle: { color: theme.colors.foreground, flex: 1, fontSize: 12, fontWeight: "600", lineHeight: 16 },
    graphCommitDetailRole: { color: accent, flexShrink: 0, fontSize: 9, fontWeight: "700", marginTop: 2 },
    graphCommitDetailSha: { color: theme.colors.foregroundMuted, fontFamily: "monospace", fontSize: 9, marginTop: 3 },
    graphCommitDetailMeta: { gap: 2, marginTop: 5 },
    graphCommitDetailMetaBlock: { gap: 4, marginTop: 5 },
    graphCommitDetailMetaText: { color: theme.colors.foregroundMuted, fontSize: 10, lineHeight: 14 },
    graphCommitDetailMetaLabel: { color: theme.colors.foregroundMuted, fontSize: 10, fontWeight: "600", lineHeight: 14 },
    graphCommitDetailTagRow: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 4 },
    historyButton: { alignItems: "center", borderColor: theme.colors.border, borderRadius: 5, borderWidth: 1, flexDirection: "row", gap: 5, justifyContent: "center", marginTop: 6, paddingHorizontal: 8, paddingVertical: 5 },
    historyButtonDisabled: { opacity: 0.6 },
    historyButtonText: { color: accent, fontSize: 10, fontWeight: "500" },
    historyEndText: { color: theme.colors.foregroundMuted, fontSize: 10, marginTop: 6, textAlign: "center" },
    treeSection: { marginTop: 10 },
    treeHeader: { minHeight: touch ? 44 : 34 },
    treeHeaderRight: { alignItems: "center", flexDirection: "row", gap: 4 },
    smallToggle: { backgroundColor: theme.colors.surface2, borderColor: theme.colors.border, borderRadius: 4, borderWidth: 1, paddingHorizontal: 6, paddingVertical: 3 },
    smallToggleText: { color: theme.colors.foregroundMuted, fontSize: 10 },
    directoryRow: { alignItems: "center", borderBottomColor: theme.colors.border, borderBottomWidth: 1, flexDirection: "row", minHeight: 29, paddingRight: 4 },
    folderChevron: { alignItems: "center", height: 16, justifyContent: "center", width: 16 },
    folderText: { color: theme.colors.foreground, flex: 1, paddingLeft: 6, fontFamily: "monospace", fontSize: compact ? 11 : 13, fontWeight: "500" },
    directoryStats: { alignItems: "center", flexDirection: "row", gap: 4 },
    directoryFileCount: { color: theme.colors.foregroundMuted, fontFamily: "monospace", fontSize: 10 },
    directoryStat: { color: theme.colors.foregroundMuted, fontFamily: "monospace", fontSize: 10 },
    fileRow: { alignItems: "center", borderBottomColor: theme.colors.border, borderBottomWidth: 1, flexDirection: "row", gap: 4, minHeight: 30, paddingRight: 4 },
    fileRowActive: { backgroundColor: tones.selected },
    fileBadge: { fontFamily: "monospace", fontSize: 12, fontWeight: "700", width: 14 },
    filePath: { color: theme.colors.foreground, flex: 1, fontFamily: "monospace", fontSize: compact ? 11 : 13, minWidth: 0 },
    fileStat: { color: theme.colors.foregroundMuted, fontFamily: "monospace", fontSize: 10, minWidth: 67, textAlign: "right" },
    emptyText: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16, paddingVertical: 8 },
    miniTag: { borderRadius: 4, borderWidth: 1, paddingHorizontal: 4, paddingVertical: 1 },
    miniTagText: { fontFamily: "monospace", fontSize: 8, fontWeight: "700" },
    footer: { alignItems: "center", backgroundColor: theme.colors.surface1, borderTopColor: theme.colors.border, borderTopWidth: 1, flexDirection: "row", justifyContent: "space-between", minHeight: 43, paddingHorizontal: compact ? 13 : 15 },
    footerButton: { backgroundColor: theme.colors.surface2, borderRadius: 5, paddingHorizontal: 7, paddingVertical: 5 },
    footerButtonContent: { alignItems: "center", flexDirection: "row", gap: 5 },
    footerButtonText: { color: accent, fontSize: 10 },
    footerTime: { color: theme.colors.foregroundMuted, fontSize: 10 },
    footerStaleTime: { color: theme.colors.statusWarning },
    reviewPanel: { gap: 8 },
    reviewOverviewHeader: { alignItems: "center", flexDirection: "row", justifyContent: "space-between", marginBottom: 2 },
    reviewOverviewTitle: { alignItems: "center", flexDirection: "row", gap: 8, minWidth: 0 },
    reviewRoundText: { color: theme.colors.foregroundMuted, fontFamily: "monospace", fontSize: 10 },
    reviewProgressScroll: { minWidth: "100%" },
    reviewProgress: { alignItems: "flex-start", flexDirection: "row", minWidth: compact ? 330 : 410, paddingHorizontal: 3, paddingVertical: 8 },
    reviewProgressStep: { alignItems: "center", minWidth: compact ? 70 : 88 },
    reviewProgressNode: { alignItems: "center", borderRadius: 999, borderWidth: 2, height: compact ? 23 : 26, justifyContent: "center", width: compact ? 23 : 26 },
    reviewProgressNodeText: { fontSize: compact ? 10 : 11, fontWeight: "800" },
    reviewProgressLabel: { fontSize: compact ? 8 : 9, marginTop: 5, maxWidth: compact ? 76 : 94, textAlign: "center" },
    reviewProgressLine: { flex: 1, height: 1, marginTop: compact ? 11 : 12, minWidth: compact ? 12 : 18 },
    reviewHistoryRow: { gap: 4 },
    reviewResultBanner: { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border, borderRadius: 6, borderWidth: 1, gap: 5, padding: 8 },
    reviewResultTitle: { color: theme.colors.foreground, flex: 1, fontSize: 11, fontWeight: "700" },
    reviewErrorBanner: { backgroundColor: theme.colors.surface1, borderColor: theme.colors.statusDanger, borderRadius: 6, borderWidth: 1, gap: 3, padding: 8 },
    reviewWarningBanner: { backgroundColor: theme.colors.surface1, borderColor: theme.colors.statusWarning, borderRadius: 6, borderWidth: 1, gap: 3, padding: 8 },
    reviewTagRow: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 5 },
    reviewMessage: { alignItems: "flex-start", borderBottomColor: theme.colors.border, borderBottomWidth: 1, flexDirection: "row", gap: 8, paddingBottom: 9, paddingTop: 4 },
    reviewMessageSystem: { opacity: 0.85 },
    reviewMessageAvatar: { alignItems: "center", borderRadius: 999, height: 23, justifyContent: "center", marginTop: 1, width: 23 },
    reviewMessageAvatarText: { fontSize: 10, fontWeight: "800" },
    reviewMessageContent: { flex: 1, minWidth: 0 },
    reviewMessageHeader: { alignItems: "center", flexDirection: "row", gap: 6, minHeight: 24 },
    reviewMessageRole: { color: theme.colors.foreground, flexShrink: 1, fontSize: 11, fontWeight: "700" },
    reviewMessageBody: { backgroundColor: theme.colors.surface2, borderColor: theme.colors.border, borderRadius: 6, borderWidth: 1, marginTop: 3, padding: 7 },
    reviewMessageText: { color: theme.colors.foreground, fontSize: 11, lineHeight: 16 },
    reviewExpandButton: { alignSelf: "flex-start", marginTop: 5 },
    reviewExpandText: { color: accent, fontSize: 10, fontWeight: "600" },
    reviewDetails: { borderTopColor: theme.colors.border, borderTopWidth: 1, gap: 6, marginTop: 7, paddingTop: 6 },
    reviewDetailSection: { gap: 4 },
    reviewDetailMeta: { color: theme.colors.foregroundMuted, fontSize: 9, lineHeight: 13 },
    reviewFindingList: { gap: 5 },
    reviewFindingRow: { alignItems: "flex-start", flexDirection: "row", gap: 5 },
    reviewFindingCopy: { flex: 1, gap: 2, minWidth: 0 },
    reviewFindingPath: { color: theme.colors.foregroundMuted, fontFamily: "monospace", fontSize: 9 },
    reviewFindingMessage: { color: theme.colors.foreground, fontSize: 10, lineHeight: 14 },
    reviewFindingFooter: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 5 },
    reviewFindingSuggestion: { color: theme.colors.foregroundMuted, flexShrink: 1, fontSize: 9, lineHeight: 13 },
    reviewCheckList: { gap: 4 },
    reviewCheckRow: { alignItems: "flex-start", flexDirection: "row", gap: 5 },
    reviewActionBar: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 3 },
    primaryReviewButton: { backgroundColor: accent, borderColor: accent, borderRadius: 5, borderWidth: 1, paddingHorizontal: 9, paddingVertical: 6 },
    primaryReviewButtonText: { color: theme.colors.accentForeground, fontSize: 10, fontWeight: "700" },
    reviewConversationButton: { marginLeft: "auto", paddingHorizontal: 3, paddingVertical: 5 },
    reviewConversationButtonText: { color: accent, fontSize: 10, fontWeight: "600" },
    reviewWorkspaceList: { gap: 3, marginTop: 4 },
    reviewWorkspaceRow: { alignItems: "center", borderBottomColor: theme.colors.border, borderBottomWidth: 1, flexDirection: "row", gap: 7, minHeight: 39, paddingVertical: 5 },
    reviewWorkspaceRowActive: { backgroundColor: theme.colors.surface2 },
    checkbox: { alignItems: "center", borderColor: theme.colors.border, borderRadius: 3, borderWidth: 1, height: 15, justifyContent: "center", width: 15 },
    checkboxActive: { backgroundColor: accent, borderColor: accent },
    checkboxTick: { color: theme.colors.accentForeground, fontSize: 10, fontWeight: "800" },
    reviewWorkspaceCopy: { flex: 1, minWidth: 0 },
    reviewWorkspaceName: { color: theme.colors.foreground, fontFamily: "monospace", fontSize: 10 },
    reviewWorkspaceMeta: { color: theme.colors.foregroundMuted, fontSize: 9, marginTop: 2 },
    reviewRepo: { borderTopColor: theme.colors.border, borderTopWidth: 1, marginTop: 8, paddingTop: 8 },
    reviewRepoCopy: { flex: 1, minWidth: 0 },
    targetRow: { alignItems: "center", flexDirection: "row", gap: 6, marginTop: 5 },
    targetInput: { backgroundColor: theme.colors.surface2, borderColor: theme.colors.border, borderRadius: 4, borderWidth: 1, color: theme.colors.foreground, flex: 1, fontFamily: "monospace", fontSize: 10, paddingHorizontal: 6, paddingVertical: 4 },
    reviewEntry: { alignItems: "center", borderTopColor: theme.colors.border, borderTopWidth: 1, flexDirection: "row", gap: 5, marginTop: 6, paddingTop: 6 },
    reviewEntryCopy: { flex: 1, minWidth: 0 },
    reviewBranch: { color: theme.colors.foreground, fontFamily: "monospace", fontSize: 9 },
    reviewEntryMeta: { color: theme.colors.foregroundMuted, fontSize: 9, marginTop: 2 },
    reviewTimeline: { marginTop: 2, paddingLeft: 4 },
    reviewTimelineNode: { borderLeftColor: theme.colors.border, borderLeftWidth: 1, flexDirection: "row", gap: 8, minHeight: 45, paddingBottom: 7, paddingLeft: 9, position: "relative" },
    reviewTimelineDot: { backgroundColor: accent, borderRadius: 4, height: 7, left: -4, position: "absolute", top: 4, width: 7 },
    reviewDetailText: { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border, borderRadius: 4, borderWidth: 1, color: theme.colors.foregroundMuted, fontFamily: "monospace", fontSize: 9, lineHeight: 13, marginTop: 4, maxHeight: 180, padding: 6 },
    arrowText: { color: theme.colors.foregroundMuted, fontSize: 13 },
    reviewTarget: { flex: 1, minWidth: 0 },
    relationText: { fontFamily: "monospace", fontSize: 9, marginTop: 2 },
    briefPanel: { backgroundColor: theme.colors.surface2, borderColor: theme.colors.border, borderRadius: 7, borderWidth: 1, marginTop: 8, padding: 8 },
    briefActions: { alignItems: "center", flexDirection: "row", gap: 4 },
    copyButton: { backgroundColor: accent, borderRadius: 4, paddingHorizontal: 7, paddingVertical: 4 },
    copyButtonText: { color: theme.colors.accentForeground, fontSize: 10, fontWeight: "700" },
    briefText: { color: theme.colors.foreground, fontFamily: "monospace", fontSize: 9, lineHeight: 14, marginTop: 7 },
    copyByRepo: { flexDirection: "row", flexWrap: "wrap", gap: 4, marginTop: 7 },
    secondaryButton: { borderColor: theme.colors.border, borderRadius: 4, borderWidth: 1, paddingHorizontal: 6, paddingVertical: 4 },
    secondaryButtonText: { color: theme.colors.foregroundMuted, fontSize: 9 },
  });
}
