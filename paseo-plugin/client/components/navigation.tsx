import type { PluginAgentPanelProps, PluginWorkspacePanelProps } from '@getpaseo/plugin/client';
import { useEffect, useState, type ReactNode } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import type { WorkspaceActivityScan } from '../../shared/workspace-activity';
import { formatCopyFrom } from '../../shared/copy';
import { readWorkspaceLineage } from '../../shared/workspace-lineage';
import { useWorkbenchCopy, useWorkbenchLocale } from '../i18n';
import type { WorkspaceSummary } from '../model';
import { Icon, ScrollView } from '../native-components';
import { useMenuNavigation } from './use-menu-navigation';
import { observerAccent, workbenchTones } from '../theme';
import { LayoutMenuItem, makeStyles, workspaceDisplayName } from './ui';

type PanelProps = PluginWorkspacePanelProps | PluginAgentPanelProps;

export function PanelHeader({
  onOpenLayoutMenu,
  theme,
  styles,
}: {
  onOpenLayoutMenu: () => void;
  theme: PanelProps["theme"];
  styles: ReturnType<typeof makeStyles>;
}) {
  const localizedCopy = useWorkbenchCopy();
  return (
    <View style={styles.panelHeader}>
      <View style={styles.panelTitleGroup}>
        <View style={styles.pluginIcon}><Icon name="GitBranch" size={14} color={observerAccent(theme)} /></View>
        <Text style={styles.panelTitle}>{localizedCopy.text_6cea90adcf}</Text>
      </View>
      <View style={styles.panelHeaderActions}>
        <Text style={styles.readOnlyText}>{localizedCopy.readOnlyObservation}</Text>
        <Pressable
          accessibilityLabel={localizedCopy.text_1744b62533}
          accessibilityRole="button"
          onLongPress={onOpenLayoutMenu}
          onPress={onOpenLayoutMenu}
          style={styles.layoutMenuButton}
        >
          <Icon name="Ellipsis" size={18} color={theme.colors.foregroundMuted}/>
        </Pressable>
      </View>
    </View>
  );
}

export function LayoutMenu({
  open,
  onClose,
  onCollapseAll,
  onExpandAll,
  onReset,
  onCreate,
  onSwitchProject,
  onOpenLimits,
  onOpenStorage,
  onOpenFileDirectories,
  fullActivity,
  onOpenModelSettings,
  onOpenWorkflowSettings,
  onOpenWorkspaceUsage,
  onOpenIntegration,
  onOpenRuntimeSettings,
  runtimeNotice,
  selectedWorkspace,
  sourceAvailable,
  onOpenCreator,
  onAddRepositories,
  onSelectMainRepositories,
  onSelectLinkedWorkspaces,
  theme,
  styles,
}: {
  open: boolean;
  onClose: () => void;
  onCollapseAll: () => void;
  onExpandAll: () => void;
  onReset: () => void;
  onCreate?: () => void;
  onSwitchProject?: () => void;
  onOpenLimits?: () => void;
  onOpenStorage?: () => void;
  onOpenFileDirectories?: () => void;
  fullActivity?: { scan: WorkspaceActivityScan | null; busy: boolean; start(): void; cancel(): void };
  onOpenModelSettings?:()=>void;
  onOpenWorkflowSettings?:()=>void;
  onOpenWorkspaceUsage?:()=>void;
  onOpenIntegration?:()=>void;
  onOpenRuntimeSettings?: () => void;
  runtimeNotice?: ReactNode;
  selectedWorkspace?: WorkspaceSummary;
  sourceAvailable?: boolean;
  onOpenCreator?: (agentId: string) => void;
  onAddRepositories?: () => void;
  onSelectMainRepositories?: () => void;
  onSelectLinkedWorkspaces?: () => void;
  theme: PanelProps["theme"];
  styles: ReturnType<typeof makeStyles>;
}) {
  const localizedCopy = useWorkbenchCopy();
  const zh = useWorkbenchLocale() === 'zh-CN';
  const [showInfo,setShowInfo]=useState(false);
  useEffect(()=>{if(!open)setShowInfo(false);},[open,selectedWorkspace?.instanceKey]);
  const lineage=readWorkspaceLineage(selectedWorkspace?.lineage);
  const dates=selectedWorkspace?[
    [localizedCopy.workspaceCreatedAt,selectedWorkspace.createdAt],
    [localizedCopy.workspaceRecordUpdatedAt,selectedWorkspace.updatedAt],
    [localizedCopy.workspaceLatestCommitAt,selectedWorkspace.latestCommitAt],
    [localizedCopy.workspaceCommitObservedAt,selectedWorkspace.latestCommitObservedAt],
  ]:[];
  type Command = [icon:string,label:string,action:(()=>void)|undefined];
  const commands=(items:Command[])=>items.map(([icon,label,action])=>action?
    <LayoutMenuItem key={label} icon={icon} label={label} onPress={action} styles={styles}/>:null);
  const workspace:Command[]=[
    ['Plus',localizedCopy.text_1623afda9e,onCreate],
    ['FolderOpen',localizedCopy.switchProject,onSwitchProject],
    ['Archive',localizedCopy.mainSelectRepositories,onSelectMainRepositories],
    ['Archive',localizedCopy.addRepositoriesMenu,onAddRepositories],
    ['GitBranch',localizedCopy.linkedSelectWorkspaces,onSelectLinkedWorkspaces],
    ['FileText',zh?'工作区用途':'Workspace purpose',onOpenWorkspaceUsage],
    ['GitCompare',zh?'合并与来源记录（实验）':'Integration and sources (experimental)',onOpenIntegration],
  ];
  const settings:Command[]=[
    ['Package',zh?'模型设置':'Model settings',onOpenModelSettings],
    ['FolderTree',zh?'开发流程设置':'Workflow settings',onOpenWorkflowSettings],
    ['Activity',zh?'本机额度':'Host limits',onOpenLimits],
    ['Database',localizedCopy.storageMenu,onOpenStorage],
    ['Folder',zh?'文件目录设置':'File directory settings',onOpenFileDirectories],
    ['Play',localizedCopy.runtimeSettingsMenu,onOpenRuntimeSettings],
  ];
  const hasWorkspace=!!selectedWorkspace||!!fullActivity||workspace.some(([, ,action])=>action);
  const hasSettings=!!runtimeNotice||settings.some(([, ,action])=>action);
  return <AnchoredMenu commands open={open} onClose={onClose} theme={theme} width={hasWorkspace||hasSettings?266:196}>
    <ScrollView style={{flexGrow:0,flexShrink:1}} keyboardShouldPersistTaps="handled">
      {commands(workspace)}
      {fullActivity?<View>
        {fullActivity.scan?.state==='running'?<>
          <Text style={[styles.layoutMenuHint,{paddingHorizontal:10}]}>{formatCopyFrom(localizedCopy,'workspaceActivityProgress',[fullActivity.scan.completed,fullActivity.scan.total])}</Text>
          <LayoutMenuItem icon="CircleX" label={localizedCopy.workspaceActivityCancel} onPress={fullActivity.cancel} disabled={fullActivity.busy} styles={styles}/>
        </>:<LayoutMenuItem icon="History" label={localizedCopy.workspaceActivityFull} onPress={fullActivity.start} disabled={fullActivity.busy} styles={styles}/>}
        {fullActivity.scan?.state==='complete'&&fullActivity.scan.errors>0?
          <Text style={[styles.layoutMenuHint,{paddingHorizontal:10}]}>{formatCopyFrom(localizedCopy,'workspaceActivityFailures',[fullActivity.scan.errors])}</Text>:null}
      </View>:null}
      {selectedWorkspace?.creator&&onOpenCreator?<LayoutMenuItem icon="MessageSquare" label={localizedCopy.openCreatorSession}
        onPress={()=>onOpenCreator(selectedWorkspace.creator!.agentId)} styles={styles}/>:null}
      {selectedWorkspace?<LayoutMenuItem icon="Info" label={zh?'工作区信息':'Workspace info'}
        expanded={showInfo} onPress={()=>setShowInfo(!showInfo)} styles={styles}/>:null}
      {selectedWorkspace&&showInfo?<View style={{paddingHorizontal:11,paddingVertical:6,gap:3}}>
        <Text selectable style={[styles.layoutMenuItemText,{fontWeight:'600'}]}>{workspaceDisplayName(selectedWorkspace,localizedCopy)}</Text>
        {selectedWorkspace.creator?<Text selectable style={styles.layoutMenuHint}>{localizedCopy.creatorSession} · {selectedWorkspace.creator.name||selectedWorkspace.creator.agentId}</Text>:null}
        {lineage?.parent?<Text selectable style={styles.layoutMenuHint}>{localizedCopy.sourceLabel} · {lineage.parent.displayName}</Text>:null}
        {dates.map(([label,value])=>value&&Number.isFinite(Date.parse(value))?<View key={label} style={{flexDirection:'row',justifyContent:'space-between',flexWrap:'wrap'}}>
          <Text style={styles.layoutMenuHint}>{label}</Text><Text selectable style={styles.layoutMenuHint}>{new Date(value).toLocaleString()}</Text>
        </View>:null)}
      </View>:null}
      {sourceAvailable===false?<Text style={[styles.layoutMenuHint,{paddingHorizontal:11}]}>{localizedCopy.sourceRemoved}</Text>:null}
      {hasWorkspace?<View style={styles.layoutMenuDivider}/>:null}
      {commands(settings)}
      {runtimeNotice}
      {hasSettings?<View style={styles.layoutMenuDivider}/>:null}
      {commands([
        ['ChevronsUp',localizedCopy.text_5f6a1bf190,onCollapseAll],
        ['ChevronsDown',localizedCopy.text_66c98ab6d8,onExpandAll],
        ['RotateCcw',localizedCopy.text_e003f209ca,onReset],
      ])}
    </ScrollView>
  </AnchoredMenu>;
}

export function AnchoredMenu({ open, onClose, theme, children, width = 190, commands = false }: {
  open: boolean;
  onClose(): void;
  theme: PanelProps["theme"];
  children: ReactNode;
  width?: number;
  commands?: boolean;
}) {
  const localizedCopy = useWorkbenchCopy();
  const root = useMenuNavigation(open, onClose, commands);
  if (!open) return null;
  const tones = workbenchTones(theme.colors);
  return (
    <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 100, elevation: 20,
      alignItems: "flex-end", paddingTop: 40, paddingBottom: 8, paddingHorizontal: 10 }}>
      <Pressable accessibilityLabel={localizedCopy.text_4d0b4688c7} onPress={onClose} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
      <View ref={root} accessibilityRole="menu" style={{
        width, maxWidth: '100%', maxHeight: '100%', flexShrink: 1,
        padding: 6, borderRadius: 9, backgroundColor: theme.colors.surface1, borderColor: tones.line, borderWidth: 1,
        ...(Platform.OS === 'web' ? { boxShadow: '0 6px 20px rgba(0, 0, 0, 0.18)' } : {}),
      }}>
        {children}
      </View>
    </View>
  );
}
