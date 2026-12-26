import { localSkillsRpc } from './shared/local-skills';
import { manageLocalSkills } from './server/workspace-skills/local';
import { registerUsage } from './server/usage/service';
import { currentInstall } from './server/current-install';
import { communicationsSkillsRpc } from './shared/communications-skills';
import { callCommunicationsSkill } from './server/workspace-skills/communications-bridge';
import { manageCommunicationsSkills } from './server/workspace-skills/communications';
import { workspaceSkillsRpc, skillCallRpc } from './shared/workspace-skills';
import { WorkspaceSkills } from './server/workspace-skills/service';
import { ProjectSkills } from './server/workspace-skills/project';
import { ioActivityRpc } from './shared/io-rpc';
import { handleIoActivity } from './server/io/rpc';
import { sharedIoStore,closeIoStore } from './server/io/store';
import { configureIo,withIo,withoutIo } from './server/io/context';
import {htmlPreviewRpc} from './shared/html-preview-rpc';
import { registerWorkspaceIntegration } from './server/workspace-integration';
import {createHtmlPreviewHandler} from './server/html-preview';
import {htmlPreviewOwner} from './server/html-preview-location';
import { OrganizerService, registerOrganizer } from './server/organizer/service';
import {changeNotesRpc} from './shared/change-notes-rpc';
import { filesRpc } from './shared/file-rpc';
import { outboundRpc } from './shared/outbound';
import { nativeFileRpc } from './shared/native-file';
import { handleNativeFile, readNativeOutboundFile } from './server/native-file';
import { queryObserver } from './server/observer';
import {handleChangeNotes} from './server/change-notes';
import { creationSource } from './server/workspace-creator';
import { defineRpc } from "@getpaseo/plugin";
import { archiveTopicsRpc, archiveTopicsDeliveryRpc } from './shared/extensions/project-communications/topics.ts';
import { topicChatMediaRpc } from './shared/topic-chat-media-rpc.ts';
import { readTopicChatMedia, readTopicChatFile } from './server/topic-chat-media.ts';
import { chatMediaRpc } from './shared/chat-media.ts';
import { chatMediaDownloadPath, describeChatMediaFile, readChatMediaFileChunk, readChatMediaImage, readChatMediaReceipt } from './server/backend/chat-media.ts';
import { basename, dirname, join } from 'node:path';
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";

import { HostConnection } from "./server/host-connection";

import { RpcMetrics } from "./server/rpc-metrics";

import { handleWorkspaceAddRepositories,handleWorkspaceCreate,handleWorkspaceOperationStatus } from "./server/workspace-operations";

import { workspaceAddRepositories,workspaceCreate,workspaceOperationStatus } from "./shared/workspace-operations";

import { registerAgentIntegration } from "./server/agent-integration";

import {pdfAssetRpc} from './shared/pdf-assets';
import {readPdfAsset} from './server/pdf-assets';
import {nativeDocumentRpc} from './shared/native-document';
import {nativeDocuments} from './server/native-document';
import { pluginRoot, closeBackends } from "./server/backend-manager";
import { handleClientDiagnostic } from "./server/client-diagnostics";
import { handleDiagnostics,handleMcpStatus } from "./server/diagnostics";
import { McpGatewayManager,setMcpGateway } from "./server/mcp-gateway";
import { closeObserverBridge,handleObserver,observerQuery } from "./server/observer";

import { registeredProjects,resolveProject,withProject } from "./server/projects";
import { handleProjectBackendStart,handleProjectBackendStatus,handleProjectRuntimeSettingsGet,handleProjectRuntimeSettingsUpdate,handleProjectSetupSave,handleProjectSetupScan,handleProjectStorage } from "./server/setup";
import { handleWorkspaceLifecycle } from "./server/workspace-lifecycle";

import { clientDiagnostic, clientDiagnosticBatch } from "./shared/client-diagnostics";
import { diagnosticsQuery,mcpStatusQuery } from "./shared/diagnostics";

import { projectsQuery } from "./shared/projects";
import { observerSettings } from "./shared/settings";
import { projectBackendStart,projectBackendStatus,projectRuntimeSettingsGet,projectRuntimeSettingsUpdate,projectSetupSave,projectSetupScan,projectStorageQuery } from "./shared/setup";
import { workspaceLifecycle } from "./shared/workspace-lifecycle";
import { extensionsRpc, communicationsConnectionRpc } from './shared/extensions';
import { communicationsRpc, communicationsDeliveryRpc } from './shared/extensions/project-communications/shared';
import { WorkbenchExtensions } from './server/extensions';

export default function contribute(server: PluginServerContext) {
  const io=sharedIoStore();configureIo(io);
  const extensions = new WorkbenchExtensions();
  extensions.restore();
  for(const route of registeredProjects()){
    try{if(new ProjectSkills(route).read().enabled)new ProjectSkills(route).prepare();}
    catch(error){console.warn('workbench_project_skill_migration_deferred',error instanceof Error?error.message:String(error));}
  }
  const workspaceSkills=new WorkspaceSkills(extensions);
  const host = new HostConnection();
  const resolveInstall = () => currentInstall(pluginRoot());
  let documents: ReturnType<typeof nativeDocuments> | undefined;
  const htmlPreviews=createHtmlPreviewHandler(host);
  const organizer = new OrganizerService({ api: () => host.api(),legacyBranches:async()=>{if(!displaySettings?.read)return{};const state=await displaySettings.read();if(state.status!=='ready')throw Error('organizer_production_settings_unavailable');return state.values.productionBranches;} });

  const metrics = new RpcMetrics();
  const gateway = new McpGatewayManager(() => {
    const root = resolveInstall();
    if (!root) throw new Error('plugin_install_pending');
    return join(root, 'mcp-gateway.mjs');
  });
  setMcpGateway(gateway);
  // Keep the plugin-owned HTTP endpoint alive for the whole generation. Agent
  // sessions retain the URL they received during injection; waiting until a
  // later injection to start the gateway leaves those existing sessions with
  // a dead port immediately after plugin reload.
  void gateway.ensure().catch(error => {
    // The gateway retries on its own when the host completes the directory swap.
    if (error instanceof Error && error.message === 'plugin_install_pending') return;
    console.error("workbench_gateway_start_failed", error instanceof Error ? error.message : String(error));
  });
  const measured: PluginServerContext = {
    ...server,
    handle: (contract, handler) => server.handle(contract, (input, context) => {
      const submethod = contract.name === "workspace.workbench.query" && typeof (input as { method?: unknown }).method === "string"
        ? `:${(input as { method: string }).method}` : "";
      const operation=()=>metrics.track(contract.name + submethod, () => handler(input, context));
      if(contract.name==='workspace.workbench.io-activity')return withoutIo(operation);
      const v=input as any, method=v.method||v.request?.action||contract.name;
      const source=v.io?.source||({ 'session.observe':'sessions','cache.scan':'space','files.request':'files','observer.versions':'git' } as Record<string,string>)[method]||contract.name.replace('workspace.workbench.','');
      return withIo(io,{source,trigger:v.io?.trigger||(/(?:save|create|delete|cleanup|write|remove|restore|prepare)/.test(method)?'mutation':'unknown'),project:v.projectConfig,workspace:v.params?.workspaceId||v.request?.workspaceId},operation);
    }),
  };
  measured.handle(ioActivityRpc,handleIoActivity);
  const cleanupUsage=registerUsage(measured,resolveInstall);
  const cleanupOrganizer = registerOrganizer(measured, organizer);
  const readOnlyHostMethods = new Set(["workspace.workbench.agent_context"]);
  registerWorkspaceIntegration(measured, host);
  const withHost: PluginServerContext = {
    ...measured,
    handle: (contract, handler) => measured.handle(contract, (input, context) => host.run(
      (paseo, client) => handler(input, Object.assign({}, context, { paseo, pluginPaseo: context.paseo })),
      readOnlyHostMethods.has(contract.name)
        || contract.name === 'workspace.workbench.communications-delivery' && ['delivery.status','delivery.targets'].includes((input as {request?:{action?:string}}).request?.action||'')
        || contract.name === 'workspace.workbench.archive-topics-delivery' && ['targets','models','receipt'].includes((input as {request?:{action?:string}}).request?.action||'')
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
  measured.handle(pdfAssetRpc,input=>readPdfAsset(pluginRoot(),input));
  measured.handle(nativeDocumentRpc,async input=>{
    try{
      if (!documents) {
        const root = resolveInstall();
        if (!root) throw new Error('plugin_install_pending');
        documents = nativeDocuments(host,root);
      }
      return {ok:true,result:await documents.handle(input)};
    }
    catch(error){
      const code=String((error as any)?.code||'document_read_failed');
      const owner=code==='path_outside_root'&&!input.request?await htmlPreviewOwner(input.path).catch(()=>undefined):undefined;
      return {ok:false,error:{code,message:error instanceof Error?error.message:String(error),...(owner?{owner}:{})}};
    }
  });
  measured.handle(htmlPreviewRpc,async input=>{
    try{
      if(input.source.kind==='native')return {ok:true,result:await htmlPreviews.native(input.source,input.operation)};
      const source=input.source;
      return await withProject(source,()=>queryObserver({method:'html.preview',params:{...source,operation:input.operation}}));
    }catch(error){
      const code=(error as any).code||'html_preview_failed';
      return {ok:false,error:{code,message:error instanceof Error?error.message:String(error),
        ...(code==='html_preview_limit'?{details:(error as any).details}:{})}};
    }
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
  measured.handle(archiveTopicsRpc,input=>extensions.topics(input.projectConfig,input.extensionId,input.connectionRevision,input.request,undefined,input.allowStatusWait));
  measured.handle(outboundRpc,async input=>{
    try{return {ok:true,result:await extensions.outbound(input.projectConfig,input.connectionRevision,input.request,(entry,offset)=>readNativeOutboundFile(host,entry,offset))};}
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
  measured.handle(localSkillsRpc,async input=>manageLocalSkills(input));
  withHost.handle(workspaceSkillsRpc,(input,context)=>workspaceSkills.manage(input,context.paseo));
  withHost.handle(skillCallRpc,async(input,context)=>{try{return await (input.packageId.startsWith('communications-')
    ? callCommunicationsSkill(input,context.paseo,extensions) : workspaceSkills.call(input,context.paseo));}catch(error){return {ok:false,error:{code:error instanceof Error?error.message:String(error)}};}});
  const cleanupAgents = registerAgentIntegration(withHost, extensions);
  measured.handle(projectsQuery, async (input) => registeredProjects({ directory: input.directory }));
  // Git worktree operations intentionally bypass the Agent host connection.
  // Native session creation belongs to Paseo.
  measured.handle(workspaceCreate, async input => {
    const result = await handleWorkspaceCreate(input);
    if (result.ok) organizer.changed(resolveProject(input));
    return result;
  });
  measured.handle(workspaceOperationStatus, handleWorkspaceOperationStatus);
  measured.handle(workspaceAddRepositories, handleWorkspaceAddRepositories);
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
  measured.handle(communicationsSkillsRpc, input => manageCommunicationsSkills(input, extensions));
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
  withHost.handle(workspaceLifecycle, (input, context) => withProject(input, () => handleWorkspaceLifecycle(input, context)));
  return async () => { await cleanupUsage(); workspaceSkills.close(); htmlPreviews.close(); await documents?.close(); await cleanupOrganizer(); await extensions.close(); cleanupAgents(); closeObserverBridge(); await Promise.all([gateway.close(), closeBackends(), host.close()]); setMcpGateway(null); configureIo(); closeIoStore(); };
}
