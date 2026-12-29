import {openNativePreview} from './native-preview-state';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useRpc } from '@getpaseo/plugin/client';
import { Pressable, Text, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { FileBrowserSettings } from '../shared/file-browser';
import { openDocument } from './document-store';
import FilesManager from './files-manager';
import { FileDirectorySettings } from './file-directory-settings';
import type { FileTransferStore } from './files-store';
import type { WorkspaceSummary } from './model';
import { Icon, Modal, useToast } from './native-components';
import { controlTitle } from './components/control-title';
import { touchInput } from './input-mode';
import { useWorkbenchLocale } from './i18n';
import { nativeFileSelections } from './native-file-state';
import { nativeFileRelativePath } from './native-file-location';
import { nativeFileRpc } from '../shared/native-file';
import { saveNativeFile } from './save-native-file';
import {prepareNativeOutboundEntry} from './files-outbound-selection';
import { FilesOutboundDialog } from './files-outbound-dialog';
import type { OutboundEntry } from '../shared/outbound';

export default function FilesWorkspacePanel({ width, project, scope, workspace, selectedWorkspace, mainWorkspace, workspaces, serverId, onSelect, store, theme, foreground, sortedListing, refreshNonce, decorationsEnabled, documentPreview, hostWorkspaceId, agentId, sessionDirectory }: {
  width: number; project: string; scope: string; workspace: WorkspaceSummary; selectedWorkspace: WorkspaceSummary; mainWorkspace?: WorkspaceSummary;
  onSelect(id: string): void; store: FileTransferStore; theme: any; foreground: boolean; sortedListing: boolean; refreshNonce?:number; decorationsEnabled: boolean;
  documentPreview: boolean; hostWorkspaceId: string; agentId?: string; sessionDirectory?: string;
  serverId: string; workspaces: WorkspaceSummary[];
}) {
  const zh = useWorkbenchLocale() === 'zh-CN', c = theme.colors, client = useQueryClient();
  const [menu, setMenu] = useState(false), [settings, setSettings] = useState(false);
  const nativeRpc = useRpc(nativeFileRpc);
  const [outboundEntries,setOutboundEntries]=useState<OutboundEntry[]>();
  const nativeFile = useSyncExternalStore(nativeFileSelections.subscribe, () => nativeFileSelections.get(serverId, hostWorkspaceId));
  const nativeAvailability = useSyncExternalStore(nativeFileSelections.subscribe, nativeFileSelections.availability);
  const directory = useQuery({ queryKey: ['workspace-workbench', project, 'file-browser-settings'],
    queryFn: () => store.call({ action: 'browser-settings' }) as Promise<FileBrowserSettings>, enabled: foreground, retry: false });
  const display = workspace.id === 'main' && directory.data ? { ...workspace, fileRoot: directory.data.effectiveDirectory } : workspace;
  const matches = nativeFile ? workspaces.filter(row => row.state === 'active').flatMap(row => {
    const root = row.id === 'main' && directory.data ? directory.data.effectiveDirectory : row.fileRoot || row.treePath || row.sourceRoot || '';
    const path = nativeFileRelativePath(nativeFile.path, sessionDirectory || '', root);
    return path ? [{ id: row.id, root, path }] : [];
  }).sort((a, b) => b.root.length - a.root.length) : [];
  const match = matches[0];
  useEffect(() => { if (foreground && nativeFile && match && match.id !== workspace.id) onSelect(match.id); }, [foreground, nativeFile, match?.id, workspace.id]);
  const main = workspace.id === 'main';
  const choose = (id: string) => { if (nativeFile) nativeFileSelections.dismiss(nativeFile); onSelect(id); setMenu(false); };
  const label = main ? (zh ? '主工作区' : 'Main workspace') : workspace.id === selectedWorkspace.id ? (zh ? '当前工作区' : 'Selected Workspace') : workspace.displayName || workspace.id;
  const touch = touchInput();
  const toolStyle = ({hovered, pressed, focused}: any) => ({
    flexDirection: 'row' as const, alignItems: 'center' as const, gap: 5,
    borderRadius: 5, paddingHorizontal: 6, minHeight: touch ? 44 : 32,
    backgroundColor: hovered || focused || pressed ? c.surface2 : 'transparent',
  });
  const toast = useToast();
  const historyTitle = zh ? '钉钉发送记录' : 'DingTalk send history';
  const shortLabel = main ? 'Main' : workspace.id === selectedWorkspace.id ? 'Current' : label;
  const toolbar = (narrow: boolean) => <>
    <Pressable accessibilityRole="button" accessibilityLabel={zh ? '切换文件浏览工作区' : 'Switch file workspace'}
      accessibilityState={{ expanded: menu }} aria-expanded={menu} onPress={() => setMenu(true)}
      ref={controlTitle(label)} accessibilityHint={label}
      style={state => [toolStyle(state), { maxWidth: 140, flexShrink: 1, minWidth: 44 }, narrow && { paddingHorizontal: 0, gap: 2 }]}>
      <Text numberOfLines={1} style={{ color:c.foreground,fontSize:12,fontWeight:'600',flexShrink:1 }}>{narrow && !zh ? shortLabel : label}</Text>
      <Icon name="ChevronDown" color={c.foregroundMuted} size={13}/>
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel={historyTitle} ref={controlTitle(historyTitle)}
      onPress={() => setOutboundEntries([])} onLongPress={narrow && touch ? () => toast.show(historyTitle) : undefined}
      style={state => [toolStyle(state), { justifyContent: 'center', minWidth: touch ? 44 : 32 }]}>
      {narrow ? <Icon name="History" size={15} color={c.foregroundMuted}/> :
        <Text style={{ color:c.foregroundMuted,fontSize:12 }}>{zh?'发送记录':'Send history'}</Text>}
    </Pressable>
  </>;
  const button = (text: string, onPress: () => void, selected = false) => <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress} style={{ paddingVertical: 10, paddingHorizontal: 8 }}><Text style={{ color: c.foreground, fontSize: 12 }}>{selected ? '✓ ' : ''}{text}</Text></Pressable>;
  return <View style={{ flex: 1, minHeight: 0 }}>
    {nativeAvailability === 'unavailable' ? <Text style={{ color: c.foregroundMuted, fontSize: 11, padding: 7 }}>{zh ? '此客户端暂不支持自动选择会话文件' : 'Automatic chat file selection is unavailable on this client'}</Text> : null}
    <FilesManager initialWidth={width} key={`${scope}:${workspace.id}:${display.fileRoot || ''}`} scope={scope} workspace={display} store={store} theme={theme} toolbarStart={toolbar} onSendFiles={setOutboundEntries} onPrepareNativeFile={target=>prepareNativeOutboundEntry(target,nativeRpc)} foreground={foreground} refreshNonce={refreshNonce} sortedListing={sortedListing} decorationsEnabled={decorationsEnabled}
      nativeFile={nativeFile} nativeRelativePath={match?.id === workspace.id ? match.path : undefined} nativeDirectory={sessionDirectory}
      onDismissNativeFile={() => { if (nativeFile) nativeFileSelections.dismiss(nativeFile); }}
      onOpenNativePreview={()=>{if(nativeFile)openNativePreview(nativeFile);}}
      onDownloadNativeFile={(target, progress) => saveNativeFile(target, nativeRpc, progress)}
      onOpenDocument={documentPreview ? (path, instance) => openDocument({ hostWorkspaceId, agentId, projectConfig: project, scope, workspaceId: display.id, workspaceName: display.displayName || display.id, instance, directory: display.fileRoot || display.treePath || display.sourceRoot || '', path }) : undefined} />
    <Modal open={menu} title={zh ? '文件浏览位置' : 'File workspace'} onOpenChange={setMenu}><Modal.Content contentContainerStyle={{ padding: 10, gap: 4 }}>
      {!main && workspace.id !== selectedWorkspace.id ? button(workspace.displayName || workspace.id, () => choose(workspace.id), true) : null}
      {selectedWorkspace.id !== 'main' ? button(`${zh ? '当前工作区' : 'Selected Workspace'} · ${selectedWorkspace.displayName || selectedWorkspace.id}`, () => choose(selectedWorkspace.id), workspace.id === selectedWorkspace.id) : null}
      {mainWorkspace ? button(zh ? '主工作区' : 'Main workspace', () => choose('main'), main) : null}
      <Text selectable style={{ color: c.foregroundMuted, fontSize: 11, paddingHorizontal: 8 }}>{display.fileRoot || display.treePath || display.sourceRoot}</Text>
      {button(zh ? '文件目录设置…' : 'File directory settings…', () => { setMenu(false); setSettings(true); })}
    </Modal.Content></Modal>
    {outboundEntries ? <FilesOutboundDialog project={project} entries={outboundEntries} theme={theme} onClose={()=>setOutboundEntries(undefined)} /> : null}
    {settings ? <FileDirectorySettings project={project} store={store} theme={theme} sessionDirectory={sessionDirectory} onClose={() => setSettings(false)} onSaved={result => { client.setQueryData(['workspace-workbench', project, 'file-browser-settings'], result); }} /> : null}
  </View>;
}
