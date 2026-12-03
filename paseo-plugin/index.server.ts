import {htmlPreviewRpc} from './shared/html-preview-rpc';
import { registerWorkspaceIntegration } from './server/workspace-integration';
import {createHtmlPreviewHandler} from './server/html-preview';
import { OrganizerService, registerOrganizer } from './server/organizer/service';
import {changeNotesRpc} from './shared/change-notes-rpc';
import { filesRpc } from './shared/file-rpc';
import { outboundRpc } from './shared/outbound';
import { nativeFileRpc } from './shared/native-file';
import { handleNativeFile } from './server/native-file';
import { queryObserver } from './server/observer';
import {handleChangeNotes} from './server/change-notes';
import { creationSource } from './server/workspace-creator';
import { defineRpc } from "@getpaseo/plugin";
import { archiveTopicsRpc, archiveTopicsDeliveryRpc } from './shared/extensions/project-communications/topics.ts';
import { topicChatMediaRpc } from './shared/topic-chat-media-rpc.ts';
import { readTopicChatMedia, readTopicChatFile } from './server/topic-chat-media.ts';
import { chatMediaRpc } from './shared/chat-media.ts';
import { chatMediaDownloadPath, describeChatMediaFile, readChatMediaFileChunk, readChatMediaImage, readChatMediaReceipt } from './server/backend/chat-media.ts';
import { basename, dirname } from 'node:path';
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { handleHandoffMaterials } from "./server/handoff-access";
import { HostConnection } from "./server/host-connection";
import { reviewLifecycleEnabled } from "./server/review/policy";
import { RpcMetrics } from "./server/rpc-metrics";
import { handleSessionOperation } from "./server/session-tools";
import { handleWorkspaceAddRepositories,handleWorkspaceCreate,handleWorkspaceOperationStatus,handleWorkspacePreview } from "./server/workspace-operations";
import { handoffMaterials } from "./shared/handoff-materials";
import { coordinatorReview,sessionOperation } from "./shared/session-tools";
import { workspaceAddRepositories,workspaceCreate,workspaceOperationStatus,workspacePreview } from "./shared/workspace-operations";

import { registerAgentIntegration } from "./server/agent-integration";
import { registerSessionRecovery } from "./server/session-recovery/register";
import { handleAgentStatus,handleWorkspaceBinding } from "./server/agent-provider";
import {
handleCoordinatorReview,
handleExecutionReportRpc,
handleReviewerReadRpc,
handleReviewerResultRpc,
handleReviewModels,
handleReviewPreview,
handleReviewSessionControl,
handleReviewSessionEvents,
handleReviewSessionList,
handleReviewSessionQuery,
handleReviewSessionStart,
handleReviewSettingsGet,
handleReviewSettingsUpdate,
registerReviewLifecycle,
sessionRecoveryReviewBridge,
} from "./server/agent-review";
import { handleAgentSessionProviders,handleAgentSessionSettingsGet,handleAgentSessionSettingsUpdate } from "./server/agent-session";
import { listArtifacts,registerArtifact } from "./server/artifacts";
import { closeBackends } from "./server/backend-manager";
import { handleClientDiagnostic } from "./server/client-diagnostics";
import { handleDiagnostics,handleMcpStatus } from "./server/diagnostics";
import { defaultMcpGatewayEntry,McpGatewayManager,setMcpGateway } from "./server/mcp-gateway";
import { closeObserverBridge,handleObserver,observerQuery } from "./server/observer";
import { digest } from "./server/orchestration-state";
import { orchestrate } from "./server/orchestrator";
import { registeredProjects,resolveProject,withProject } from "./server/projects";
import { handleProjectBackendStart,handleProjectBackendStatus,handleProjectRuntimeSettingsGet,handleProjectRuntimeSettingsUpdate,handleProjectSetupSave,handleProjectSetupScan,handleProjectStorage } from "./server/setup";
import { handleWorkspaceLifecycle } from "./server/workspace-lifecycle";
import { agentDelegate,agentStatusQuery } from "./shared/agent";
import {
executionReport,
reviewerRead,
reviewerResult,
reviewModels,
reviewPreview,
reviewSessionControl,
reviewSessionEvents,
reviewSessionList,
reviewSessionQuery,
reviewSessionStart,
reviewSettingsGet,
reviewSettingsUpdate,
} from "./shared/agent-review";
import { agentSessionProviders,agentSessionSettingsGet,agentSessionSettingsUpdate } from "./shared/agent-session";
import { artifactList,artifactRegister } from "./shared/artifacts";
import { clientDiagnostic, clientDiagnosticBatch } from "./shared/client-diagnostics";
import { diagnosticsQuery,mcpStatusQuery } from "./shared/diagnostics";
import { workspaceBindingQuery,workspaceDelegate,workspaceHandoffPreview } from "./shared/handoff";
import { projectsQuery } from "./shared/projects";
import { observerSettings } from "./shared/settings";
import { projectBackendStart,projectBackendStatus,projectRuntimeSettingsGet,projectRuntimeSettingsUpdate,projectSetupSave,projectSetupScan,projectStorageQuery } from "./shared/setup";
import { workspaceLifecycle } from "./shared/workspace-lifecycle";
import { extensionsRpc, communicationsConnectionRpc } from './shared/extensions';
import { communicationsRpc, communicationsDeliveryRpc } from './shared/extensions/project-communications/shared';
import { WorkbenchExtensions } from './server/extensions';

export default function contribute(server: PluginServerContext) {
  const extensions = new WorkbenchExtensions();
  extensions.restore();
  const host = new HostConnection();
  const htmlPreviews=createHtmlPreviewHandler(host);
  const organizer = new OrganizerService({ api: () => host.api(),legacyBranches:async()=>{if(!displaySettings?.read)return{};const state=await displaySettings.read();if(state.status!=='ready')throw Error('organizer_production_settings_unavailable');return state.values.productionBranches;} });
  const cleanupOrganizer = registerOrganizer(server, organizer);
  const metrics = new RpcMetrics();
  const gateway = new McpGatewayManager(defaultMcpGatewayEntry);
  setMcpGateway(gateway);
  // Keep the plugin-owned HTTP endpoint alive for the whole generation. Agent
  // sessions retain the URL they received during injection; waiting until a
  // later injection to start the gateway leaves those existing sessions with
  // a dead port immediately after plugin reload.
  void gateway.ensure().catch(error => {
    console.error("workbench_gateway_start_failed", error instanceof Error ? error.message : String(error));
  });
  const measured: PluginServerContext = {
    ...server,
    handle: (contract, handler) => server.handle(contract, (input, context) => {
      const submethod = contract.name === "workspace.workbench.query" && typeof (input as { method?: unknown }).method === "string"
        ? `:${(input as { method: string }).method}` : "";
      return metrics.track(contract.name + submethod, () => handler(input, context));
    }),
  };
  const readOnlyHostMethods = new Set([
    "workspace.workbench.agent_context", "workspace.workbench.agent.status",
    "workspace.workbench.binding", "workspace.workbench.agent-review.models",
    "workspace.workbench.agent-review.preview", "workspace.workbench.agent-review.session",
    "workspace.workbench.agent-review.sessions", "workspace.workbench.agent-review.events",
    "workspace.workbench.handoff-materials", "workspace.workbench.agent-review.reviewer-read",
  ]);
  registerWorkspaceIntegration(measured, host);
  const withHost: PluginServerContext = {
    ...measured,
    handle: (contract, handler) => measured.handle(contract, (input, context) => host.run(
      (paseo, client) => handler(input, Object.assign({}, context, { paseo, pluginPaseo: context.paseo, exportHistory: async (agentId: string) => {
        if (!client.buildAgentForkContext) throw new Error("handoff_history_unavailable: Host history export is unavailable");
        try { return await client.buildAgentForkContext(agentId); }
        catch (error) {
          if (/unsupported|unknown.*(method|message|request)|not implemented/i.test(String(error))) throw new Error("handoff_history_unavailable: Host does not support chat history export");
          throw error;
        }
      } })),
      readOnlyHostMethods.has(contract.name)
        || contract.name === "workspace.workbench.orchestrate" && (input as { action?: string }).action === "status"
        || contract.name === "workspace.workbench.session" && ["status", "receipt", "history", "wait"].includes(String((input as { action?: string }).action))
        || contract.name === 'workspace.workbench.communications-delivery' && ['delivery.status','delivery.targets'].includes((input as {request?:{action?:string}}).request?.action||'')
        || contract.name === 'workspace.workbench.archive-topics-delivery' && ['targets','models','receipt'].includes((input as {request?:{action?:string}}).request?.action||'')
        || contract.name === "workspace.workbench.coordinator-review" && (input as { action?: string }).action === "read"
        || contract.name === "workspace.workbench.lifecycle" && (input as { action?: string }).action === "inspect",
    )),
    on: (name, handler) => measured.on(name, async (event, context) => {
      // Persist lifecycle facts even if the host connection is temporarily down.
      const paseo = await host.api().catch(() => context.paseo);
      return handler(event, { ...context, paseo });
    }),
  };
  withHost.handle(changeNotesRpc,(input,context)=>withProject(input,()=>handleChangeNotes(input,context)));
  measured.handle(nativeFileRpc, input => handleNativeFile(host, input));
  measured.handle(htmlPreviewRpc,async input=>{
    try{
      if(input.source.kind==='native')return {ok:true,result:await htmlPreviews.native(input.source,input.operation)};
      const source=input.source;
      return await withProject(source,()=>queryObserver({method:'html.preview',params:{...source,operation:input.operation}}));
    }catch(error){return {ok:false,error:{code:(error as any).code||'html_preview_failed',message:error instanceof Error?error.message:String(error)}};}
  });
  measured.handle(filesRpc, input => withProject(input, async () => {
    const response = await queryObserver({ method: 'files.request', params: input.request });
    if (input.request.action !== 'delegate' || !response.ok || (response.result as any)?.pending) return response;
    try {
      const target = response.result as { cwd: string; path: string };
      return await host.run(async (_api, client) => {
        if (!client.requestDownloadToken || !client.getLastServerInfoMessage) throw new Error('Host download capability is unavailable');
        const token = await client.requestDownloadToken(target.cwd, target.path);
        const serverId = client.getLastServerInfoMessage()?.serverId;
        if (!token.token || token.error || !serverId) throw new Error(token.error || 'Host download token unavailable');
        return { ok: true, result: { url: '/api/files/download?token=' + encodeURIComponent(token.token), serverId } };
      });
    } catch (error) { return { ok: false, error: { code: 'file_download_host_unavailable', message: error instanceof Error ? error.message : String(error) } }; }
  }));
  const displaySettings=measured.registerSettings(observerSettings);
  measured.handle(communicationsConnectionRpc,input=>extensions.connection(input.projectConfig,input.extensionId,input.action,input));
  measured.handle(extensionsRpc, input => input.action === 'status' ? extensions.state(input.projectConfig,input.extensionId) : extensions.setEnabled(input.projectConfig,input.extensionId,input.action==='enable'));
  measured.handle(communicationsRpc, input => extensions.request(input.projectConfig,input.extensionId,input.request));
  measured.handle(archiveTopicsRpc,input=>extensions.topics(input.projectConfig,input.extensionId,input.connectionRevision,input.request));
  measured.handle(outboundRpc,async input=>{
    try{return {ok:true,result:await extensions.outbound(input.projectConfig,input.connectionRevision,input.request)};}
    catch(error){return {ok:false,error:error instanceof Error?error.message:String(error)};}
  });
  measured.handle(topicChatMediaRpc,async input=>{
    const route=resolveProject(input);
    if(input.action==='read')return readTopicChatMedia(route,input);
    if(!input.assetId)throw Error('topic_media_outside_selection');
    const file=readTopicChatFile(route,{...input,assetId:input.assetId});
    const selected=await describeChatMediaFile(file.path,file.size);
    if(input.action==='chunk')return readChatMediaFileChunk(selected,input.offset,input.revision);
    return host.run(async(_api,client)=>{
      if(!client.requestDownloadToken||!client.getLastServerInfoMessage)throw Error('chat_media_download_unavailable');
      const token=await client.requestDownloadToken(dirname(file.path),basename(file.path));
      const serverId=client.getLastServerInfoMessage()?.serverId;
      if(!token.token||token.error||!serverId)throw Error('chat_media_download_unavailable');
      return {url:'/api/files/download?token='+encodeURIComponent(token.token),serverId,name:file.fileName,size:selected.size,revision:selected.revision};
    });
  });
  measured.handle(chatMediaRpc, async input => {
    const receipt = await readChatMediaReceipt(input.agentId, input.messageId, input.receiptId);
    if (input.action !== 'read') {
      if (!input.assetId) throw Error('chat_media_outside_selection');
      const { path, file } = await chatMediaDownloadPath(receipt, input.assetId);
      const selected=await describeChatMediaFile(path,file.size);
      if(input.action==='chunk')return readChatMediaFileChunk(selected,input.offset,input.revision);
      return host.run(async (_api, client) => {
        if (!client.requestDownloadToken || !client.getLastServerInfoMessage) throw Error('chat_media_download_unavailable');
        const token = await client.requestDownloadToken(dirname(path), basename(path));
        const serverId = client.getLastServerInfoMessage()?.serverId;
        if (!token.token || token.error || !serverId) throw Error('chat_media_download_unavailable');
        return { url: '/api/files/download?token=' + encodeURIComponent(token.token), serverId, name: file.name,size:selected.size,revision:selected.revision };
      });
    }
    if (input.assetId) return readChatMediaImage(receipt, input.assetId);
    return { images: receipt.images, videos: [], files: receipt.files.map(({ uploadId, uploadName, modifiedAt, ...file }) => ({ ...file, available: Boolean(uploadId) })) };
  });
  withHost.handle(archiveTopicsDeliveryRpc,(input,context)=>extensions.topics(input.projectConfig,input.extensionId,input.connectionRevision,input.request,context));
  // Delivery alone needs the host connection. Other extension operations remain usable while it reconnects.
  withHost.handle(communicationsDeliveryRpc,(input,context)=>extensions.request(input.projectConfig,input.extensionId,input.request,context));
  withHost.handle(workspaceHandoffPreview, (input, context) => withProject(input, () => orchestrate("preview", { requestId: digest(input.handoff), workspaceId: input.workspaceId, baseRefs: {}, handoff: input.handoff }, input.parentAgentId, context)));
  withHost.handle(handoffMaterials, (input, context) => withProject(input, () => handleHandoffMaterials(input, context)));
  withHost.handle(sessionOperation, (input, context) => withProject(input, () => handleSessionOperation(input, context)));
  withHost.handle(coordinatorReview, (input, context) => withProject(input, () => handleCoordinatorReview(input, context)));
  // Backends are started on demand by the active project request.  Warming all
  // registered projects here amplified cold-start Git work and made an idle
  // panel look unavailable while unrelated projects were still starting.
  withHost.handle(reviewSessionQuery, (input, context) => withProject(input, () => handleReviewSessionQuery(input, context)));
  measured.handle(reviewSessionList, (input) => withProject(input, () => handleReviewSessionList(input)));
  measured.handle(reviewSessionEvents, (input) => withProject(input, () => handleReviewSessionEvents(input)));
  measured.handle(reviewSettingsGet, (input) => withProject(input, () => handleReviewSettingsGet(input)));
  measured.handle(reviewSettingsUpdate, (input) => withProject(input, () => handleReviewSettingsUpdate(input)));
  measured.handle(agentSessionSettingsGet, (input) => withProject(input, () => handleAgentSessionSettingsGet()));
  measured.handle(agentSessionSettingsUpdate, (input) => withProject(input, () => handleAgentSessionSettingsUpdate(input)));
  withHost.handle(agentSessionProviders, (input, context) => withProject(input, () => handleAgentSessionProviders(context)));
  withHost.handle(artifactRegister, (input, context) => withProject(input, () => registerArtifact(input, context)));
  measured.handle(artifactList, (input) => withProject(input, () => listArtifacts()));
  withHost.handle(reviewModels, (input, context) => withProject(input, () => handleReviewModels(input, context)));
  withHost.handle(reviewPreview, (input, context) => withProject(input, () => handleReviewPreview(input, context)));
  withHost.handle(reviewSessionStart, (input, context) => withProject(input, () => handleReviewSessionStart(input, context)));
  withHost.handle(reviewSessionControl, (input, context) => withProject(input, () => handleReviewSessionControl(input, context)));
  withHost.handle(executionReport, (input, context) => withProject(input, () => handleExecutionReportRpc(input, context)));
  withHost.handle(reviewerRead, (input, context) => withProject(input, () => handleReviewerReadRpc(input, context)));
  withHost.handle(reviewerResult, (input, context) => withProject(input, () => handleReviewerResultRpc(input, context)));
  const cleanupRecovery = registerSessionRecovery(measured, host, sessionRecoveryReviewBridge(host));
  const cleanupAgents = registerAgentIntegration(withHost, () => host.api());
  // Review lifecycle hooks are opt-in.  Git observation and Workspace
  // creation must never start, steer or repair an Agent implicitly.
  const cleanupReviewLifecycle = reviewLifecycleEnabled()
    ? registerReviewLifecycle(withHost)
    : () => {};
  measured.handle(projectsQuery, async (input) => registeredProjects({ directory: input.directory }));
  // Git worktree operations intentionally bypass the Agent host connection.
  // Delegation/handoff remains a separate operation with its own identity.
  measured.handle(workspaceCreate, async input => {
    const result = await handleWorkspaceCreate(input);
    if (result.ok) organizer.changed(resolveProject(input));
    return result;
  });
  measured.handle(workspaceOperationStatus, handleWorkspaceOperationStatus);
  measured.handle(workspaceAddRepositories, handleWorkspaceAddRepositories);
  // Handoff preview is local and read-only.  It deliberately bypasses the
  // Paseo Agent host connection; execution/delegation remains host-bound.
  measured.handle(workspacePreview, handleWorkspacePreview);
  measured.handle(projectSetupScan, handleProjectSetupScan);
  measured.handle(projectSetupSave, handleProjectSetupSave);
  measured.handle(projectStorageQuery, input => withProject(input, async () => {
    const storage = await handleProjectStorage(input);
    const [health, tasks] = await Promise.all([queryObserver({ method: 'observer.health', params: {} }), queryObserver({ method: 'files.request', params: { action: 'tasks', limit: 1 } })]);
    if (!health.ok || !tasks.ok) return storage;
    const memory = (health.result as any)?.cache?.memory, transfers = tasks.result as any;
    return { ...storage, derived: { cacheBytes: memory?.bytes || 0, cacheLimit: memory?.maxBytes || 0, cacheEntries: memory?.entries || 0, temporaryBytes: transfers.temporaryBytes || 0, incompleteTasks: transfers.incompleteTasks || 0 } };
  }));
  measured.handle(clientDiagnostic, handleClientDiagnostic);
  measured.handle(clientDiagnosticBatch, input => {
    let result = { ok: true, retained: 0 };
    for (const event of input.events) result = handleClientDiagnostic(event);
    return result;
  });
  measured.handle(diagnosticsQuery, input => handleDiagnostics(input, metrics));
  measured.handle(mcpStatusQuery, input => handleMcpStatus(input));
  measured.handle(projectRuntimeSettingsGet, (input) => withProject(input, () => handleProjectRuntimeSettingsGet(input)));
  measured.handle(projectRuntimeSettingsUpdate, (input) => withProject(input, () => handleProjectRuntimeSettingsUpdate(input)));
  measured.handle(projectBackendStart, async (input) => ({ ...await handleProjectBackendStart(input), hostTransport: host.status(), rpcMetrics: metrics.snapshot() }));
  measured.handle(projectBackendStatus, async (input) => ({ ...await handleProjectBackendStatus(input), hostTransport: host.status(), rpcMetrics: metrics.snapshot() }));
  if (process.env.WORKBENCH_TEST_HOST_DROP === "1") {
    const isolatedHostFault = defineRpc({ name: "workspace.workbench.test.host-fault",
      input: z.object({ action: z.enum(["drop", "probe", "gc"]) }),
      output: z.object({ ok: z.boolean(), state: z.string(), reconnects: z.number(), heapUsed: z.number().optional() }) });
    measured.handle(isolatedHostFault, async input => {
      if (input.action === "drop") await host.injectDisconnectForIsolatedTest();
      else if (input.action === "probe") await host.run(api => api.agents.list({ page: { limit: 1 } }), true);
      else {
        if (typeof global.gc !== "function") throw new Error("isolated_gc_unavailable");
        global.gc();
      }
      const status = host.status();
      return { ok: true, state: status.state, reconnects: status.reconnects,
        ...(input.action === "gc" ? { heapUsed: process.memoryUsage().heapUsed } : {}) };
    });
  }
  measured.handle(observerQuery, async (input, context) => {
    if(input.method.startsWith("notes.")) throw new Error("notes_use_authorized_interface");
    if (input.method === "workspace.create") {
      const { creator: _ignored, contextAgentId, ...params } = input.params || {};
      input = { ...input, params: { ...params, creator: withProject(input, () => creationSource({ contextAgentId: typeof contextAgentId === "string" ? contextAgentId : undefined })) } };
    }
    const response = await handleObserver(input, context);
    if (response.ok && input.method === 'workspace.create') organizer.changed(resolveProject(input));
    if (input.method !== "observer.versions" || !response.ok || !response.result || typeof response.result !== "object") return response;
    return { ...response, result: { ...response.result, hostTransport: host.status() } };
  });
  withHost.handle(agentStatusQuery, (input, context) => withProject(input, () => handleAgentStatus(input, context)));
  withHost.handle(agentDelegate, (input, context) => withProject(input, async () => {
    try { return agentDelegate.output.parse({ ...(await orchestrate("execute", { requestId: digest(input.handoff), workspaceId: input.workspaceId, baseRefs: {}, handoff: input.handoff }, input.parentAgentId, context) as Record<string, unknown>), workspaceId: input.workspaceId }); }
    catch (error) { return { ok: false, action: "blocked" as const, workspaceId: input.workspaceId, error: { code: "handoff_blocked", message: (error as Error).message } }; }
  }));
  withHost.handle(workspaceBindingQuery, (input, context) => withProject(input, () => handleWorkspaceBinding(input, context)));
  withHost.handle(workspaceDelegate, (input, context) => withProject(input, async () => {
    try { return workspaceDelegate.output.parse({ ...(await orchestrate("execute", { requestId: digest(input.handoff), workspaceId: input.workspaceId, baseRefs: {}, handoff: input.handoff }, input.parentAgentId, context) as Record<string, unknown>), workspaceId: input.workspaceId }); }
    catch (error) { return { ok: false, action: "blocked" as const, workspaceId: input.workspaceId, error: { code: "handoff_blocked", message: (error as Error).message } }; }
  }));
  withHost.handle(workspaceLifecycle, (input, context) => withProject(input, () => handleWorkspaceLifecycle(input, context)));
  return async () => { htmlPreviews.close(); await cleanupOrganizer(); await extensions.close(); await cleanupRecovery(); cleanupAgents(); cleanupReviewLifecycle(); closeObserverBridge(); await Promise.all([gateway.close(), closeBackends(), host.close()]); setMcpGateway(null); };
}
