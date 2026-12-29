import { withIo, type IoSink } from "../io/context.ts";
import { htmlOperation } from '../../shared/html-preview-rpc.ts';
import {locateHtmlWorkspace,managedHtmlOwner} from './html-preview-location.ts';
import { WorkspaceIntegration } from './workspace-integration.ts';
import { integrationExperimentEnabled } from '../integration-experiment.mjs';
import { existsSync } from '../io/fs.ts';
import { join } from 'node:path';
import { WORKSPACE_STATUS_PROTOCOL } from '../../shared/workspace-status.ts';
import { checkWorkspaceStatus } from './workspace-status.ts';
import { WORKSPACE_ACTIVITY_PROTOCOL } from "../../shared/workspace-activity.ts";
import { TEST_OBSERVATION_PROTOCOL } from '../../shared/test-observation.ts';
import { observeWorkspaceTests } from './test-observation.ts';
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
import { backendBuildId } from "../../shared/build-id.mjs";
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
  build = backendBuildId();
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
  private get testProtocol() {
    const mode = this.config.testObservationMode;
    return mode === 'enabled' || mode === 'auto' ? TEST_OBSERVATION_PROTOCOL : undefined;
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
      workspaceStatusProtocol: WORKSPACE_STATUS_PROTOCOL,
      testObservationProtocol: this.testProtocol,
      testObservationMode: this.config.testObservationMode,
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
    if(method==='html.locate'&&params.owner===true)return {owner:await managedHtmlOwner(this.files.roots,String(params.path||''))};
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
        if (params.includeTestCapability === true) return { ...result, testObservationProtocol: this.testProtocol };
        return result;
      }
      case 'workspace.git-status':
        return checkWorkspaceStatus(this.observation, params, signal);
      case "workspace.activity":
        return this.observation.activityRequest(params);
      case "workspace.tests": {
        const mode = this.config.testObservationMode;
        if (!this.testProtocol)
          throw new WorkbenchError('test_observation_disabled', 'Test observation is unavailable in this project');
        const id = String(params.workspaceId || "");
        const result = await observeWorkspaceTests(this.workspaces.get(id), params, signal);
        if (mode !== this.config.testObservationMode)
          throw new WorkbenchError('test_observation_changed', 'Test observation settings changed during the read');
        const current = this.workspaces.get(id);
        if (current.state !== 'active' || workspaceInstanceKey(current as any) !== result.instanceKey)
          throw new WorkbenchError('workspace_identity_changed', 'Workspace was replaced during observation');
        return result;
      }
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
        return this.workspaces.mainCandidates(params.refresh === true);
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
