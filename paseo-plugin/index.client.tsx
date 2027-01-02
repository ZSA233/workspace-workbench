import {previewPanels} from './shared/preview-registry';
import {configureNativePreviewOpener} from './client/native-preview-state';
import {clearHtmlPreviews} from './client/html-preview-reader';
import {configureDocumentOpener,clearDocuments,openDocument} from "./client/document-store";
import type { PluginAgentPanelProps, PluginClientContext, PluginSurfaceProps, PluginWorkspacePanelProps, PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { ActivityIndicator, Platform, Text, View } from "react-native";
import { useEffect, useState, useSyncExternalStore, type ComponentType } from "react";
import { registerOfficialPill } from "./client/capsule-item";
import { QuotaContext } from "./client/resources/quota-context";
import { createQuotaReader, type QuotaApi } from "./client/resources/quota-reader";
import { revealWorkbench, contextSurfacePrefix, createOpenGuard, workbenchDestination } from "./client/open-workbench";

import { clearFileReviews, configureFileReviewOpener, openFileReview } from "./client/file-review-store";
import { copy, getWorkbenchCopy } from "./shared/copy";
import { NativePreviewPanel, PreviewFilePanel, DocumentPanel, FileReviewPanel, WorkbenchPanel, WorkbenchSurfacePanel } from "./client/entry-panels";
import { atInitializationStage, createRegistrationScope, INITIALIZATION_REVISION, type RegistrationScope } from "./client/initialization";
import { localeFromHostProps } from "./client/i18n";
import { configureNativeDiagnosticReporter, installNativeRenderErrorHook, reportNativeDiagnostic } from "./client/native-diagnostics";
import { clearWorkbenchWorkspaceSnapshots, markWorkbenchWorkspaceSnapshotsReady, removeWorkbenchWorkspaceSnapshot, setWorkbenchWorkspaceSnapshot } from "./client/surface-context";
import { createRegistrationQueue } from "./client/registration-queue";
import { createDiagnosticSender } from "./client/diagnostic-sender";
import { createAndroidWorkspaceContext } from "./client/android-workspace-context";
import { observeDesktopWorkspaceContext, type DesktopWorkspaceDirectoryApi } from "./client/desktop-workspace-context";
import { workspaceDirectorySnapshot } from "./client/workspace-directory";
import {topicChatMediaKind,topicChatMediaSchema,type TopicChatMedia} from './shared/topic-chat-media';
import {chatMediaKind,chatMediaSchema,type ChatMedia} from './shared/chat-media';

const observerSurfaceId = "workbench";
const loadTopicChatImages=()=>import('./client/topic-chat-media');
function TopicChatImageEntry(props:PluginTimelineItemProps<TopicChatMedia>){
  const [Component,setComponent]=useState<ComponentType<typeof props>>(),[failed,setFailed]=useState(false);
  useEffect(()=>{if(props.item.data.hidden)return;let active=true;void loadTopicChatImages().then(module=>{if(active)setComponent(()=>module.TopicChatImages);})
    .catch(()=>{if(active)setFailed(true);});return ()=>{active=false;};},[props.item.data.hidden]);
  if(props.item.data.hidden)return null;
  return Component?<Component {...props}/>:<View style={{alignSelf:'flex-end',width:180,height:120,justifyContent:'center',alignItems:'center'}}>
    {failed?<Text style={{color:props.theme.colors.foregroundMuted,fontSize:12}}>图片暂不可用</Text>:<ActivityIndicator color={props.theme.colors.foregroundMuted}/>}</View>;
}
function ChatMediaEntry(props:PluginTimelineItemProps<ChatMedia>){
  const [Component,setComponent]=useState<ComponentType<typeof props>>(),[failed,setFailed]=useState(false);
  useEffect(()=>{let active=true;void loadTopicChatImages().then(module=>{if(active)setComponent(()=>module.SessionChatMedia);})
    .catch(()=>{if(active)setFailed(true);});return()=>{active=false;};},[]);
  return Component?<Component {...props}/>:<View style={{alignSelf:'flex-end',padding:12}}>
    {failed?<Text style={{color:props.theme.colors.foregroundMuted,fontSize:12}}>附件预览暂不可用</Text>:<ActivityIndicator color={props.theme.colors.foregroundMuted}/>}</View>;
}

// Paseo 0.8 exposes workspace actions on the injected API. Older desktop
// shells can still evaluate a plugin bundle before they enforce the manifest
// requirement, so keep the optional integration isolated and let Explorer
// panels continue to work when that API is absent.
type WorkspaceApiCompatibility = DesktopWorkspaceDirectoryApi & {
  open?: (directory: string) => Promise<{ id: string }>;
};

export default function contribute(client: PluginClientContext) {
  const scope = createRegistrationScope(reportNativeDiagnostic);
  const platform = Platform.OS || "unknown";
  const diagnosticSender = createDiagnosticSender(client);
  configureNativeDiagnosticReporter({ platform, report: diagnosticSender.report, errorsOnly: platform === "android" });
  scope.own("diagnostics", () => { configureNativeDiagnosticReporter(null); diagnosticSender.close(); });
  try {
    return atInitializationStage("registration", () => {
      if (platform !== "web" && platform !== "android") {
        scope.optional("native-render-error-hook", installNativeRenderErrorHook);
      }
      contributeClient(client, scope, platform);
      if (platform === 'android') reportNativeDiagnostic('android-client-policy', { workspaceObservation: 'on-demand', globalErrorHook: 'disabled' });
      console.info(`[workbench/${INITIALIZATION_REVISION}] registered`, platform);
      return scope.close;
    });
  } catch (error) { scope.close(); throw error; }
}

function contributeClient(client: PluginClientContext, scope: RegistrationScope, platform: string) {
  const reader = createQuotaReader(client.paseo as unknown as QuotaApi);
  const officialPill = registerOfficialPill(client, openWorkbench, reader);
  if (officialPill) scope.own("official-workbench-pill", officialPill);
  if (platform === 'web') {
    let retired = false;
    scope.own('native-file-selection-lifetime', () => { retired = true; });
    void import('./client/native-file-context').then(module => {
      if (!retired) scope.own('native-file-selection', module.observeNativeFiles());
    }).catch(error => { if (!retired) scope.failure('native-file-selection', error); });

  }
  if (platform === "web" && !officialPill) {
    let retired = false;
    scope.own("capsule-runtime", () => { retired = true; });
    void import("./client/workbench-capsule").then(module => {
      if (!retired) scope.optional("workbench-capsule", () => module.observeWorkbenchCapsule(client, openWorkbench, reader));
    }).catch(() => { if (!retired) console.info("[workbench] overview unavailable"); });
  }
  if(typeof client.addTimelineRenderer==='function')scope.optional('topic-chat-images',()=>client.addTimelineRenderer({kind:topicChatMediaKind,version:1,schema:topicChatMediaSchema,
    Component:TopicChatImageEntry}));
  if(typeof client.addTimelineRenderer==='function')scope.optional('chat-media',()=>client.addTimelineRenderer({kind:chatMediaKind,version:1,schema:chatMediaSchema,Component:ChatMediaEntry}));
  const workspaceApi = ((client as unknown as { paseo?: { workspaces?: WorkspaceApiCompatibility } }).paseo)?.workspaces;
  const androidContext = platform === "android" ? createAndroidWorkspaceContext(workspaceApi) : null;
  if (androidContext) scope.own("android-workspace-context", androidContext.close);
  let nativeCapsule: ReturnType<typeof import('./client/workbench-capsule')['createWorkbenchCapsule']> | undefined;
  let capsuleRetired = false, nativeCapsuleGeneration = 0;
  scope.own('native-capsule-lifetime', () => { capsuleRetired = true; nativeCapsule?.close(); });
  function ContextualWorkbenchPanel(props: PluginWorkspacePanelProps | PluginAgentPanelProps) {
    useEffect(() => androidContext?.observe(), []);
    useEffect(() => {
      // Native SDK has no focused-agent stream. Activate one pill only after
      // an explicit contextual panel opening, preserving ordinary chat cost.
      const generation = ++nativeCapsuleGeneration;
      if (officialPill) return;
      if (props.context !== 'agent') { nativeCapsule?.select(undefined); return; }
      void import('./client/workbench-capsule').then(module => {
        if (officialPill || capsuleRetired || generation !== nativeCapsuleGeneration) return;
        nativeCapsule ??= module.createWorkbenchCapsule(client, openWorkbench, reader);
        nativeCapsule.select({ serverId: props.host.id, workspaceId: props.workspaceId, agentId: props.agentId });
      }).catch(error => { if (!capsuleRetired) scope.failure('native-workbench-capsule', error); });
    }, [props.host.id, props.workspaceId, props.context, props.context === 'agent' ? props.agentId : '']);
    return <WorkbenchPanel {...props} />;
  }
  function HomePanel(props: PluginWorkspacePanelProps | PluginAgentPanelProps) {
    return <QuotaContext.Provider value={reader}>{platform === "web"
      ? <WorkbenchPanel {...props}/> : <ContextualWorkbenchPanel {...props}/>}</QuotaContext.Provider>;
  }
  function registerPanel(panel: Parameters<PluginClientContext["addWorkspacePanel"]>[0]) {
    return scope.register(`panel:${panel.id}`, () => client.addWorkspacePanel(panel));
  }
  function registerOptionalPanel(panel: Parameters<PluginClientContext["addWorkspacePanel"]>[0]) {
    // Secondary panel locations need not be available on every host.
    return scope.optional(`panel:${panel.id}`, () => client.addWorkspacePanel(panel));
  }
  function registerCommand(command: Parameters<PluginClientContext["addCommandCenterItem"]>[0]) {
    return scope.register(`command:${command.id}`, () => client.addCommandCenterItem(command));
  }
  const openGuard = createOpenGuard();
  const contextSurfaces = new Map<string, () => void>();
  let surfaceContext: { workspaceId: string; agentId?: string; key: string } | null = null;
  const surfaceListeners = new Set<() => void>();
  let surfaceMounts = 0;
  let disposed = false;
  const headerButtons = new Map<string, { remove(): void }>();
  const headerQueue = createRegistrationQueue({ deferred: platform !== "web", report: reportNativeDiagnostic });
  scope.own("workspace-state", () => {
    disposed = true;
    headerQueue.close();
    clearWorkbenchWorkspaceSnapshots();
    surfaceContext = null;
    surfaceListeners.clear();
    for (const cleanup of contextSurfaces.values()) cleanup();
    contextSurfaces.clear();
    for (const workspaceId of headerButtons.keys()) {
      try { removeHeaderButton(workspaceId); } catch (error) { scope.failure("header:cleanup", error); }
    }
  });
  function ContextualSurface(props: PluginSurfaceProps) {
    reportNativeDiagnostic("contextual-surface-entry", { hostId: props.host.id });
    const context = useSyncExternalStore((listener) => { surfaceListeners.add(listener); return () => { surfaceListeners.delete(listener); }; }, () => surfaceContext, () => surfaceContext);
    useEffect(() => {
      const releaseContext = androidContext?.observe();
      surfaceMounts++;
      return () => {
        releaseContext?.();
        surfaceMounts--;
        void Promise.resolve().then(() => { if (surfaceMounts === 0) surfaceContext = null; });
      };
    }, []);
    if (!context) return <QuotaContext.Provider value={reader}><WorkbenchSurfacePanel {...props} /></QuotaContext.Provider>;
    return <QuotaContext.Provider value={reader}><WorkbenchSurfacePanel key={context.key} {...props} target={{ workspaceId: context.workspaceId, agentId: context.agentId }} /></QuotaContext.Provider>;
  }
  function openWorkbench(workspaceId: string, agentId?: string) {
    const destination = workbenchDestination(platform, workspaceId, agentId);
    if (disposed || !workspaceId || !openGuard.allow(JSON.stringify([destination.kind, destination.id, workspaceId, agentId]))) return;
    try {
      if (destination.kind === "panel") revealWorkbench(client, workspaceId, agentId);
      else {
        if (surfaceContext?.key !== destination.id) {
          surfaceContext = { workspaceId, agentId, key: destination.id };
          surfaceListeners.forEach((listener) => listener());
        }
        // The host obtains the sheet title from the sidebar registration.
        // Reuse its named surface while keeping selection in a separate store.
        client.openSurface(observerSurfaceId);
      }
    } catch (error) {
      console.error("workbench_open_failed");
      // The global surface remains an explicit recovery entry.
      client.openSurface("workspace-workbench-open-failed");
    }
  }
  function FailureSurface(props: PluginSurfaceProps) {
    useEffect(() => androidContext?.observe(), []);
    const copy = getWorkbenchCopy(localeFromHostProps(props));
    return <View style={{ flex: 1 }}><Text style={{ padding: 12, color: props.theme.colors.statusWarning }}>{copy.openFailed}</Text><WorkbenchSurfacePanel {...props} /></View>;
  }
  scope.register("surface", () => client.addSurface(observerSurfaceId, ContextualSurface));
  scope.register("failure-surface", () => client.addSurface("workspace-workbench-open-failed", FailureSurface));
  scope.register("sidebar", () => client.addSidebarItem({
    id: "workspace-workbench-sidebar",
    title: "Workspace Workbench",
    icon: "GitBranch",
    surface: observerSurfaceId,
  }));
  registerPanel({
    id: "workspace-workbench-workspace",
    title: "Workspace Workbench",
    icon: "GitBranch",
    context: "workspace",
    locations: ["explorer"],
    Component: HomePanel,
  });
  registerPanel({
    id: "workspace-workbench-agent",
    title: "Workspace Workbench",
    icon: "GitBranch",
    context: "agent",
    locations: ["explorer"],
    Component: HomePanel,
  });
  registerOptionalPanel({
    id: "workspace-workbench-file",
    title: "Workspace Changes",
    // GitBranch is available in the native icon registry. Keep the
    // registration icon conservative; the panel itself still renders the
    // detailed diff UI after it has opened.
    icon: "GitBranch",
    context: "workspace",
    locations: ["workspace"],
    Component: FileReviewPanel,
  });
  registerOptionalPanel({
    id: "workspace-workbench-file-agent",
    title: "Workspace Changes",
    icon: "GitBranch",
    context: "agent",
    locations: ["workspace"],
    Component: FileReviewPanel,
  });

  registerOptionalPanel({id:'workspace-workbench-document',title:'File Viewer',icon:'GitBranch',context:'workspace',locations:['workspace'],Component:DocumentPanel});
  registerOptionalPanel({id:'workspace-workbench-document-agent',title:'File Viewer',icon:'GitBranch',context:'agent',locations:['workspace'],Component:DocumentPanel});
  registerOptionalPanel({id:'workspace-workbench-html',title:'File Preview',icon:'FileText',context:'workspace',locations:['workspace'],Component:NativePreviewPanel});
  scope.register('native-preview-opener',()=>configureNativePreviewOpener(target=>client.openPanel('workspace-workbench-html',{workspaceId:target.workspaceId,location:'workspace'})));
  scope.own('html-preview-resources',clearHtmlPreviews);
  const filePanels=client as unknown as {addFilePanel?:(contribution:{id:string;title:string;icon:string;files:{extensions:string[]};Component:typeof PreviewFilePanel})=>()=>void};
  if(typeof filePanels.addFilePanel==='function')for(const {id,title,extensions} of previewPanels)scope.optional(id+'-file-panel',()=>filePanels.addFilePanel!({id,title,icon:'FileText',files:{extensions:[...extensions]},Component:PreviewFilePanel}));
  scope.register('document-opener',()=>configureDocumentOpener((selection,back)=>{
    if(!selection.hostWorkspaceId&&selection.directory&&workspaceApi?.open){void workspaceApi.open(selection.directory).then(workspace=>{if(!disposed)openDocument({...selection,hostWorkspaceId:workspace.id});}).catch(error=>console.error('document_open_failed',error));return;}
    if (back && platform === "web") return revealWorkbench(client, selection.hostWorkspaceId, selection.agentId);
    const panel = back ? (selection.agentId ? "workspace-workbench-agent" : "workspace-workbench-workspace")
      : (selection.agentId ? "workspace-workbench-document-agent" : "workspace-workbench-document");
    client.openPanel(panel, { workspaceId: selection.hostWorkspaceId, agentId: selection.agentId, location: back ? "explorer" : "workspace" });
  }));

  scope.register("file-review-opener", () => configureFileReviewOpener((request) => {
    if (!request.hostWorkspaceId && request.directory && request.selection) {
      const selection = request.selection;
      if (!workspaceApi?.open) {
        console.error("file_panel_open_failed", "workspace_api_unavailable");
        return;
      }
      void workspaceApi.open(request.directory).then((workspace) => {
        if (disposed) return;
        openFileReview(selection, { ...request, hostWorkspaceId: workspace.id });
      }).catch((error) => console.error("file_panel_open_failed", error));
      return;
    }
    const options = {
      workspaceId: request.hostWorkspaceId,
      location: "workspace" as const,
      ...(request.agentId ? { agentId: request.agentId } : {}),
    };
    client.openPanel(request.panelId, options);
  }));

  // Workspace panels are discoverable from Paseo's Explorer tab menu, but the
  // host does not pin third-party panels beside its built-in Files/Changes
  // tabs. Add a small workspace-header entry so the panel remains one click
  // away without registering a full-screen surface.
  const removeHeaderButton = (workspaceId: string) => {
    headerQueue.cancel(workspaceId);
    if (surfaceContext?.workspaceId === workspaceId) { surfaceContext = null; surfaceListeners.forEach((listener) => listener()); }
    for (const [id, cleanup] of contextSurfaces) {
      if (id.startsWith(contextSurfacePrefix(workspaceId))) { cleanup(); contextSurfaces.delete(id); }
    }
    const registration = headerButtons.get(workspaceId);
    if (!registration) return;
    headerButtons.delete(workspaceId);
    registration.remove();
  };

  const addHeaderButton = (workspaceId: string) => {
    if (disposed || headerButtons.has(workspaceId)) return;
    headerQueue.enqueue(workspaceId, () => registerHeaderButton(workspaceId));
  };
  const registerHeaderButton = (workspaceId: string) => {
    if (disposed || headerButtons.has(workspaceId)) return;
    headerButtons.set(
      workspaceId,
      scope.step("header", () => client.addHeaderButton({
        id: "workspace-workbench",
        workspaceId,
        button: {
          title: "Open Workspace Workbench",
          icon: "GitBranch",
          label: copy.headerLabel,
          behavior: {
            kind: "action",
            onPress() {
              openWorkbench(workspaceId);
            },
          },
        },
      })),
    );
  };

  if (platform !== "android") scope.register("workspace-context", () => observeDesktopWorkspaceContext(workspaceApi, {
    upsert(workspace) {
      addHeaderButton(workspace.id);
      const snapshot = workspaceDirectorySnapshot(workspace);
      if (snapshot) setWorkbenchWorkspaceSnapshot(snapshot);
      else removeWorkbenchWorkspaceSnapshot(workspace.id);
    },
    remove(id) {
      removeHeaderButton(id);
      removeWorkbenchWorkspaceSnapshot(id);
      clearFileReviews(id); clearDocuments(id);
    },
    ready: markWorkbenchWorkspaceSnapshotsReady,
  }));

  registerCommand({
    id: "open-workspace-workbench",
    title: "Open Workspace Workbench",
    icon: "GitBranch",
    keywords: ["workspace", "git", "branch", "review", "changes"],
    context: "workspace",
    onSelect({ workspace }) {
      openWorkbench(workspace.id);
    },
  });

  scope.own("workspace-lifetime", () => { disposed = true; });
}
