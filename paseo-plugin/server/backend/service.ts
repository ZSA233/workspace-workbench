import { withIo, type IoSink } from "../io/context.ts";
import { htmlOperation } from '../../shared/html-preview-rpc.ts';
import {locateHtmlWorkspace} from './html-preview-location.ts';
import { WorkspaceIntegration } from './workspace-integration.ts';
import { integrationExperimentEnabled } from '../integration-experiment.mjs';
import { existsSync } from '../io/fs.ts';
import { join } from 'node:path';
import { WORKSPACE_ACTIVITY_PROTOCOL } from "../../shared/workspace-activity.ts";
import { workspaceInstanceKey } from '../../shared/workspace-lineage.ts';
import { workspaceMaterials } from './production-coverage.ts';
import {organizerVersions} from './organizer-versions.ts';
import {ChangeNotes} from './change-notes.ts';
import { CacheManagement } from './cache-management.ts';
import { WorkspaceFiles } from './files.ts';
import { compareRepository, fetchComparisonRef } from './repository-comparison.ts';
import type {ObservationScheduler} from './observation-scheduler.ts';
import { RuntimeReadQueue } from './runtime-read-queue.ts';
import { sessionEnvironment } from './session-environment.ts';
import { resolveRuntimeDeclarations } from './runtime-declarations.ts';
import { PrepareTasks } from "./prepare-tasks.ts";
import { EventLoopMetrics } from "../event-loop-metrics.ts";
import { gitDiagnostics, withMutationGit } from "./git.ts";
import { buildId } from "../../shared/build-id.mjs";
import { loadConfig, type Config } from "./config.ts";
import { Workspaces } from "./workspaces.ts";
import { ObservationCache } from "./cache.ts";
import { Runtime } from "./runtime.ts";
import { Observation, protocol } from "./observation.ts";
import { runtimeIdentity } from "./identity.ts";

import { stable, hash, WorkbenchError, type Json } from "./storage.ts";
export const managementMethods = new Set([
  "observer.reload",
  "workspace.create",
  "workspace.orphan.adopt",
  "workspace.addRepositories",
  "workspace.prepare",
  "workspace.cleanup",
  "workspace.remove",
  "workspace.restore",
  "workspace.delete",
  "main.repositories.save",
  "linked.workspaces.save",
]);
export class Service {
  io?:IoSink;
  integrations?: WorkspaceIntegration;
  cacheManagement: CacheManagement;
  files: WorkspaceFiles;
  notes: ChangeNotes;
  config: Config;
  workspaces: Workspaces;
  runtime: Runtime | null;
  preparations: PrepareTasks;
  environmentReads = new RuntimeReadQueue();
  cache: ObservationCache;
  observation: Observation;
  startedAt = Date.now();
  eventLoop = new EventLoopMetrics();
  version: string;
  build = buildId(["../server/io/context.ts","../server/io/store.ts","../server/io/fs.ts","../server/io/fs-promises.ts","../server/io/sqlite.ts","../server/io/network.ts","../shared/io-activity.ts","../server/html-preview-location.ts", "../server/backend/html-preview-location.ts", "../server/backend/html-preview-paths.ts", "../server/integration-experiment.mjs", "../shared/workspace-integration.ts", "../server/backend/workspace-integration.ts", "../server/backend/integration-storage.ts", "./html-preview.ts", "./html-preview-rpc.ts", "../server/backend/html-preview.ts", "../server/backend/html-preview-builder.ts", "../shared/document-media.ts", "../server/backend/workspace-workflow.ts", "../shared/workspace-usage.ts", "../server/backend/organizer-facts.ts", "../server/backend/organizer-versions.ts", "../server/backend/read-cancellation.ts", "../server/backend/production-reads.ts", "../server/backend/production-publication.ts", "../server/backend/cache-schedule.ts", "../server/backend/cache-accounting.ts", "../server/backend/cache-coordination.ts", "../server/backend/cache-management.ts", "../server/backend/cache-provider.ts", "../server/backend/cache-go.ts", "../server/backend/cache-measure.ts", "../server/backend/cache-lease.ts", "../server/backend/cache-guards.ts", "../server/backend/activity-head.ts", "./cache-management.ts", "../server/backend/syntax-service.ts", "../server/backend/syntax-worker.ts", "../server/backend/documents.ts", "../server/backend/diff-syntax.ts", "./code-syntax.ts", "./document.ts", "../server/backend/process.ts", "../server/backend/file-decorations.ts", "../server/backend/repository-status.ts", "../server/backend/repository-demand.ts", "./file-decorations.ts", "../server/backend/file-stage-ignore.ts", "../server/backend/file-io.ts", "../server/backend/file-cleanup.ts", "../server/backend/files.ts", "../server/backend/file-roots.ts", "../server/backend/file-browser.ts", "./file-browser.ts", "../server/backend/file-journal.ts", "../server/backend/file-tasks.ts", "./files.ts","../server/backend/production-coverage.ts", "../shared/organizer.ts", "../server/backend/service.ts", "../server/backend/change-notes.ts", "../server/backend/change-note-catalog.ts", "./change-notes.ts", "../server/backend/repository-comparison.ts", "../server/backend/diff-content.ts", "../server/backend/diff-context.ts", "./diff-context.ts", "./comparison.ts", "../server/backend/observation.ts", "../server/backend/observation-scheduler.ts", "../server/backend/native-watcher.ts", "../server/backend/native-watcher-process.ts", "../server/backend/native-watcher-worker.ts", "../server/backend/cache.ts", "../server/backend/git.ts", "../server/backend/workspace-activity.ts", "./workspace-activity.ts", "../server/backend/workspace-refs.ts", "./observation-policy.ts", "../server/backend/file-diff.ts", "../server/backend/diff-content.ts", "../server/backend/diff-read-tasks.ts", "../server/backend/repository-refresh.ts", "../server/backend/observation-records.ts", "../server/backend/observation-records-worker.ts", "../server/backend/derived-json.ts", "../server/backend/storage.ts", "../server/backend/file-statistics.ts", "../server/backend/git-scheduler.ts", "./diff-read.ts", "./task-state.ts", "../server/backend/basic-reads.ts", "../server/backend/prepare-tasks.ts", "../server/backend/prepare-worker.ts", "../server/backend/operation-storage.ts", "../server/backend/runtime-install-lock.ts", "../server/backend/runtime.ts", "../server/backend/session-environment.ts", "../server/backend/runtime-declarations.ts", "../server/backend/runtime-tools.ts", "../server/backend/runtime-layout.ts", "../server/backend/runtime-summary.ts", "../server/backend/runtime-observation.ts", "../server/backend/runtime-read-queue.ts", "../server/backend/environment-snapshots.ts", "../server/backend/workspaces.ts", "../server/backend/workspace-records.ts", "../server/backend/workspace-catalog.ts", "../server/backend/workspace-directory.ts", "../server/backend/workspace-creation.ts", "../server/backend/workspace-removal.ts", "../server/backend/workspace-deletion.ts", "../server/backend/workspace-activity-guard.ts", "../server/backend/workspace-record-encoding.ts", "../server/backend/workspace-infrastructure.ts", "../server/backend/workspace-scope.ts", "../server/backend/workspace-lineage.ts", "./workspace-lineage.ts"]);
  constructor(config: Config, version = "0.1.3", dependencies:{scheduler?:ObservationScheduler;cacheClock?:()=>number;io?:IoSink}={}) {
    this.io=dependencies.io;
    this.config = config;
    this.version = version;
    this.workspaces = new Workspaces(config);
    this.cacheManagement = new CacheManagement(this.workspaces, {
      latestCommitAt: workspace => this.observation.activity.summary(workspace).latestCommitAt,
      rosterVersion: () => String(this.observation.scheduler.rosterRevision),
    });
    this.notes = new ChangeNotes(this.workspaces,path=>String(this.observation.scheduler.token(path,'working')));
    this.runtime = config.toolchain ? new Runtime(config) : null;
    this.cache = new ObservationCache(config,dependencies.cacheClock);
    this.observation = new Observation(
      this.workspaces,
      this.runtime,
      this.cache,
      dependencies.scheduler,
    );
    this.workspaces.onOrphanScanChanged = () => this.observation.scheduler.rosterChanged();
    this.workspaces.onDiscoveryChanged = () => this.observation.scheduler.rosterChanged();
    this.observation.scheduler.onActivity = ids => { for (const id of ids) this.cacheManagement.noteWorkspaceActivity(id); };
    this.observation.activity.onHeadChange = id => this.cacheManagement.noteWorkspaceActivity(id);
    this.preparations = new PrepareTasks(this.workspaces, workspaceId => { this.cacheManagement.noteWorkspaceActivity(workspaceId); this.observation.scheduler.published({workspaceId}); });
    this.workspaces.preparationActive = id => this.preparations.active(id);
    this.cache.onProduced = scope => this.observation.scheduler.published(scope);
    this.files = new WorkspaceFiles(this.workspaces, this.cache, (id, paths) => { this.cacheManagement.noteWorkspaceActivity(id); this.observation.scheduler.filesChanged(id, paths); }, this.observation.status, this.observation.diffContent.syntax);
  }
  health() {
    const caps = this.workspaces.capabilities();
    return {
      schemaVersion: protocol,
      service: "workspace-workbench",
      implementation: "node",
      version: this.version,
      buildId: this.build,
      generation: this.observation.diffTasks.generation,
      eventLoop: this.eventLoop.snapshot(),
      environmentReads: this.environmentReads.health(),
      git: gitDiagnostics(),
      recordReads: this.workspaces.observationRecords.health(),
      filesProtocol: 1,
      documentPreviewProtocol:1,
      htmlPreviewProtocol:1,
      ...(integrationExperimentEnabled() ? { workspaceIntegrationProtocol: 1 } : {}),
      ...(existsSync(join(this.config.stateRoot, 'experimental-integrations')) ? { workspaceIntegrationRecords: true } : {}),
      syntaxHighlightProtocol:1,
      fileDecorationsProtocol: 1,
      downloadSelectionProtocol: 1,
      fileReadWindowProtocol: 1,
      directoryListingProtocol: 2,
      contextProtocol:1, diffRead: this.observation.diffTasks.health(),
      refreshProtocol: 1,
      refreshControls: this.observation.refresh.controlHealth(),
      prepareProtocol: 1,
      environmentProtocol: 1,
      cacheManagementProtocol: 1,
      basicSummaryProtocol: 1,
      workspaceActivityProtocol: WORKSPACE_ACTIVITY_PROTOCOL,
      demandObservationProtocol:1,
      workspaceActivity: this.observation.activity.health(),
      fileStatistics: this.observation.statistics.health(),
      project: {
        id: this.config.projectId,
        displayName: this.config.displayName,
      },
      capabilities: {
        ...caps,
        workspaceCreate: caps.create,
        workspacePrepare: caps.prepare,
        workspaceCleanup: caps.cleanup,
        agentProvider: caps.agent ? "paseo" : null,
      },
      timing: this.config.timing,
      uptimeSeconds: (Date.now() - this.startedAt) / 1000,
      cache: this.cache.status(),
      observationScheduler: this.observation.scheduler.health(),
    };
  }
  async handle(method: string, params: Json = {}, signal?: AbortSignal): Promise<Json> {
    return withIo(this.io,{project:this.config.configPath,projectName:this.config.displayName,workspace:params.workspaceId},()=>this.dispatch(method,params,signal));
  }
  private async dispatch(method:string,params:Json,signal?:AbortSignal):Promise<Json>{
    if(method==='html.locate')return locateHtmlWorkspace(this.files.roots,String(params.directory||''),String(params.path||''));
    if (method === 'integration.request') {
      this.integrations ||= new WorkspaceIntegration(this.workspaces, integrationExperimentEnabled, id => {
        this.cache.invalidateWorkspace(id); this.observation.scheduler.force(id);
        this.observation.scheduler.published({ workspaceId: id });
      });
      return this.integrations.request(params.request, params.actor, params.sessions);
    }
    if (method === 'organizer.materials') return workspaceMaterials(this.observation, params, signal);
    if (method === 'organizer.versions') return {...await organizerVersions(this.observation,params,signal),notesRevision:this.notes.revision};
    if (method === 'cache.list') return this.cacheManagement.list(params);
    if (method === 'cache.scan') return this.cacheManagement.scan(params);
    if (method === 'cache.task') return this.cacheManagement.task(params);
    if (method === 'cache.cleanup') return this.cacheManagement.cleanup(params);
    if (method === 'html.preview') return this.files.htmlPreview(params.workspaceId,params.instance,params.path,htmlOperation.parse(params.operation));
    if (method === 'files.request') {
      const result = await this.files.request(params,signal);
      if (params.action === 'browser-configure') this.observation.scheduler.rosterChanged();
      return result;
    }
    if (method === 'notes.read') return this.notes.read(params,signal);
    if (method === 'notes.write') return this.workspaces.mutations.run(()=>this.notes.write(params,params.author));
    if (method === 'notes.manage') return this.workspaces.mutations.run(()=>this.notes.manage(params));
    if (method === 'notes.feedback') return this.workspaces.mutations.run(()=>this.notes.feedback(params));
    if (method === 'workspace.prepare.task') return params.action === 'status' ? this.preparations.request(params) : this.workspaces.mutations.run(() => this.preparations.request(params));
    if (method === 'workspace.prepare') {
      const task = await this.workspaces.mutations.run(() => this.preparations.request({...params, action:'start', requestId: params.requestId || `legacy:${hash(stable(params))}`}));
      const state = await this.preparations.wait(task.operationId);
      if (state.state === 'ready' || state.state === 'failed' && state.repositories[0]?.result) return state.repositories[0].result;
      if (state.state === 'interrupted') throw new WorkbenchError('operation_interrupted', 'Preparation interrupted; inspect the operation before continuing', {operationId:task.operationId,method:'workspace.prepare.task',action:'status',statusTool:'workbench_workspace_operation_status',dispatched:true});
      throw new WorkbenchError('operation_pending', 'Runtime preparation continues; query its operation status without replaying it', {operationId:task.operationId,method:'workspace.prepare.task',action:'status',statusTool:'workbench_workspace_operation_status',dispatched:true});
    }
    if (managementMethods.has(method))
      return withMutationGit(() => this.workspaces.mutations.run(async () => {
        if (!["observer.reload", "main.repositories.save", "linked.workspaces.save"].includes(method) && !this.config.managementEnabled)
          throw new WorkbenchError(
            "capability_unavailable",
            "workspace management disabled",
          );
        try {
          return await this.mutate(method, params);
        } finally {
          this.workspaces.invalidateOrphanScan();
          this.workspaces.observationRecords.invalidate();
          if (params.workspaceId) this.cache.invalidateWorkspace(String(params.workspaceId));
          this.observation.scheduler.force(params.workspaceId ? String(params.workspaceId) : undefined);
          this.observation.scheduler.rosterChanged();
          this.observation.activityRosterChanged();
        }
      }));
    switch (method) {
      case 'workflow.settings.get': return this.workspaces.workflow.settings();
      case 'workspace.usage.get': {
        const row=this.workspaces.get(String(params.workspaceId||''));
        if(params.instanceKey!==undefined&&params.instanceKey!==workspaceInstanceKey(row as any))throw new WorkbenchError('workspace_identity_changed','工作区已被替换，请重新打开');
        return {usage:row.usage||null,usageRevision:hash(stable(row.usage||null))};
      }
      case 'workflow.settings.save': return this.workspaces.mutations.run(async () => this.workspaces.workflow.saveSettings(params));
      case 'workspace.usage.save': return this.workspaces.mutations.run(async () => {
        if (!this.config.managementEnabled) throw new WorkbenchError('capability_unavailable', 'workspace management disabled');
        const row = this.workspaces.workflow.saveUsage(params);
        this.workspaces.observationRecords.invalidate(); this.cache.invalidateWorkspace(row.id);
        this.observation.scheduler.rosterChanged(); this.observation.scheduler.published({workspaceId:row.id});
        return { ...row, usageRevision: hash(stable(row.usage || null)) };
      });
      case "observer.versions":
        return {...await (params.demand===true?this.observation.demand.read(Array.isArray(params.workspaceIds)?params.workspaceIds.slice(0,100).filter((id:unknown)=>typeof id==="string"):[],signal,params.demandRefs!==false,params.forceDemand===true):this.observation.scheduler.versions(Array.isArray(params.workspaceIds)?params.workspaceIds.slice(0,100).filter((id:unknown)=>typeof id==="string"):[])),notesRevision:this.notes.revision};
      case "observer.health":
        return this.health();
      case 'workspace.skill-targets': {
        const metadata = await this.workspaces.observationRecords.request('roster', {});
        return {items:metadata.workspaces.filter((w:Json)=>w.state!=='removed'&&w.state!=='record_invalid').map((w:Json)=>({workspaceId:w.id,workspaceName:w.displayName||w.id,instanceKey:workspaceInstanceKey(w as any),roots:[...new Set([w.treePath,...(w.repositories||[]).map((r:Json)=>r.worktreePath||r.sourcePath)].filter(Boolean))]}))};
      }
      case "workspace.list": {
        // A partial roster must never evict unrelated file handles or activity.
        if (params.titleAssociations) return this.workspaces.observationRecords.request('titleAssociations', params.titleAssociations);
        const result = await this.observation.list(params, signal);
        this.files.reconcile(result.workspaces);
        return result;
      }
      case "workspace.activity":
        return this.observation.activityRequest(params);
      case "workspace.orphan.preview":
        return this.workspaces.orphanPreview(String(params.workspaceId || ""), signal);
      case "workspace.detail": {
        const result = await this.observation.detail(params, signal);
        try {
          const record = this.workspaces.get(String(params.workspaceId));
          result.workspace.advisories = [...this.workspaces.workflow.advisories(record), ...await this.workspaces.workflow.inspect(record, params.workflowProductionBranches, ()=>this.observation.scheduler.published({workspaceId:record.id}))];
        } catch { /* Optional guidance cannot break a cached Git view. */ }
        return result;
      }
      case "workspace.identify":
        return this.workspaces.observationRecords.request('identify', { directory: String(params.directory || this.config.sourceRoot) });
      case "workspace.operation.status": {
        const preparation = await this.preparations.request({action:'status',operationId:String(params.operationId || '')});
        if(preparation.state !== 'idle') return {operationId:preparation.operationId,workspaceId:preparation.workspaceId,stage:preparation.state,result:preparation};
        const status = this.workspaces.operationStatus(String(params.operationId || ""));
        return { ...status, ...(status.result?.usage ? { usage: status.result.usage } : {}), advisories: this.creationAdvisories(status.result) };
      }
      case "main.repositories.list":
        return this.workspaces.mainCandidates();
      case "linked.workspaces.list":
        return this.workspaces.linkedCandidates();
      case "linked.workspace.preview":
        return this.workspaces.previewGitlink(params);
      case "workspace.environment": {
        const deadline = Math.min(Date.now() + (Number(params.observationBudgetMs) || 2000), Number(params.environmentDeadline) || Infinity);
        const {environmentDeadline,observationBudgetMs,...identity} = params;
        return this.environmentReads.read(stable({config:this.config,params:identity}),deadline,signal,owned => sessionEnvironment(this,{...params,environmentDeadline:deadline},owned));
      }
      case "workspace.runtime": {
        const w = this.workspaces.get(String(params.workspaceId || ""));
        if (!w.managed)
          throw new WorkbenchError(
            "workspace_not_managed",
            "live workspace is not managed",
          );
        if (w.state !== "active")
          throw new WorkbenchError(
            "workspace_state_invalid",
            "workspace is not active",
          );
        if (Object.keys(w.repositoryAdditions || {}).length)
          throw new WorkbenchError(
            "repository_addition_pending",
            "recover repository additions before starting a task",
          );
        const repositories = [];
        for (const repo of w.repositories)
          repositories.push(await runtimeIdentity(repo, this.config));
        const resolved = await resolveRuntimeDeclarations(this.config,w);
        const toolchain = this.runtime ? new Runtime(resolved.config).summary(w) : null;
        return {
          schemaVersion: protocol,
          workspaceId: w.id,
          managed: true,
          treePath: w.treePath,
          sourceRoot: w.sourceRoot,
          repositories,
          capabilities: this.workspaces.capabilities(),
          toolchain,
        };
      }
      case "observer.refresh":
        return this.observation.refresh.request(params);
      case "repository.fetch":
        return fetchComparisonRef(this.observation, params);
      case "repository.compare":
        return compareRepository(this.observation, params, signal);
      case "repository.summary":
        return this.observation.refresh.query(method, params, signal);
      case "repository.diff.read":
        return this.observation.diffRead(params);
      case "repository.graph":
      case "repository.changes":
      case "repository.diff":
        return this.observation.repositoryQuery(method, params, signal);
      default:
        throw new WorkbenchError(
          method.startsWith("agent.")
            ? "agent_provider_required"
            : "method_not_allowed",
          "method is not supported",
        );
    }
  }
  private async mutate(method: string, params: Json): Promise<Json> {
    if (params.workspaceId && (method === "workspace.remove" || method === "workspace.addRepositories" || ["workspace.cleanup", "workspace.delete"].includes(method) && params.confirm === true)) this.files.assertIdle(String(params.workspaceId));
    if (method === "main.repositories.save") return this.workspaces.saveMainSelection(params);
    if (method === "linked.workspaces.save") return this.workspaces.saveLinkedSelection(params);
    if (method === "observer.reload") {
      const next = loadConfig(this.config.configPath);
      for (const key of [
        "projectId",
        "sourceRoot",
        "workspaceRoot",
        "stateRoot",
        "socketPath",
        "recordsRoot",
        "treesRoot",
        "repositories",
        "managementEnabled",
      ] as const)
        if (stable(next[key]) !== stable(this.config[key]))
          throw new WorkbenchError(
            "config_reload_required",
            "project layout changes require backend restart",
          );
      const runtime = next.toolchain ? new Runtime(next) : null;
      this.config = next;
      this.workspaces.config = next;
      this.cache.config = next;
      this.runtime = runtime;
      this.observation.runtime = runtime;
      return {
        reloaded: true,
        project: { id: next.projectId, displayName: next.displayName },
      };
    }
    if (method === "workspace.create") { const result = await this.workspaces.create(params); return { ...result, advisories: this.creationAdvisories(result) }; }
    if (method === "workspace.orphan.adopt") return this.workspaces.adoptOrphan(params);
    if (method === "workspace.addRepositories") {
      const workspace: Json = await this.workspaces.add(params);
      if (!this.runtime) return {...workspace,preparations:[]};
      const task = await this.preparations.request({action:'start',workspaceId:workspace.id,repositories:params.repositories,requestId:`add-prepare:${hash(stable(params))}`});
      const state = await this.preparations.wait(task.operationId);
      return {...workspace, preparationOperationId:task.operationId, preparations:state.repositories.map((repo:Json)=>repo.result || {repositoryId:repo.id,status:repo.state,operationId:task.operationId})};

    }
    if (method === "workspace.remove") { const prior = this.workspaces.get(String(params.workspaceId)); const result = await this.workspaces.remove(params); if (result.removed) this.retireDerived(String(params.workspaceId), prior); return result; }
    if (method === "workspace.restore") { const result = await this.workspaces.restore(params); this.observation.scheduler.activateWorkspace(String(params.workspaceId)); return result; }
    const prior = this.workspaces.get(String(params.workspaceId));
    const result: Json = await this.workspaces.cleanup(params, method === "workspace.delete");
    if (result.deleted || result.removed) this.retireDerived(String(params.workspaceId), prior);
    return result;
  }
  private creationAdvisories(row: Json) {
    try { return this.workspaces.workflow.advisories(row); }
    catch { return [{ code: 'workflow_guidance_unavailable', message: '工作区已创建，流程提示暂不可用；请勿重复创建。' }]; }
  }
  private retireDerived(id: string, prior: Json) {
    this.files.retire(id);
    this.observation.diffTasks.retireWorkspace(id); this.observation.scheduler.retireWorkspace(id);
    const remaining = this.workspaces.list().filter((w: Json) => w.state !== 'removed' && w.id !== id);
    this.cache.reconcileWorkspaces(remaining); this.cache.evictWorkspace(id); this.observation.activity.reconcileWorkspaces(remaining);
    if (!remaining.some((w: Json) => w.state === 'record_invalid')) {
      const shared = new Set(remaining.flatMap((w: Json) => (w.repositories || []).map((r: Json) => r.worktreePath || r.sourcePath)));
      this.observation.statistics.evictPaths((prior.repositories || []).map((r: Json) => r.worktreePath || r.sourcePath).filter((path: string) => !shared.has(path)));
    }
  }
  async close() {
    await this.integrations?.close();
    await this.workspaces.workflow.close();
    const activity = this.observation.activity.close();
    await this.cacheManagement.close();
    await this.files.close();
    this.observation.status.close();
    this.observation.production.close();
    this.eventLoop.close();
    await this.environmentReads.close();
    await this.preparations.close();
    await this.workspaces.observationRecords.close();
    await this.observation.refresh.close();
    await this.observation.diffTasks.close();
    await this.observation.statistics.close();
    await this.workspaces.mutations.drain();
    await this.observation.close();
    await activity;
    await this.observation.scheduler.close();
    await this.cache.close();
  }
}
