import { join } from 'node:path';
import { existsSync } from '../io/fs.ts';
import { readWorkspaceUsage, workflowSettingsSchema, type WorkflowSettings, type WorkspaceContribution, type WorkspaceUsage, type WorkflowAdvisory } from '../../shared/workspace-usage.ts';
import { workspaceInstanceKey, workspaceSource } from '../../shared/workspace-lineage.ts';
import { atomicJson, canonical, hash, readJson, stable, WorkbenchError, type Json } from './storage.ts';
import { Git, withBackgroundGit } from './git.ts';
import { readActivityHead, readActivityReference } from './activity-head.ts';
import type { Config, Repository } from './config.ts';
import { repositoryPath } from './config.ts';
import type { WorkspaceDirectory } from './workspace-directory.ts';
import type { WorkspaceRecords } from './workspace-records.ts';

type Dependencies = { config(): Config; directory: Pick<WorkspaceDirectory, 'get'>; records: Pick<WorkspaceRecords, 'save'> };
/** Guidance is advisory. Purpose/source identity is independent of the guidance switch. */
export class WorkspaceWorkflow {
  private deps: Dependencies;
  private checks = new Map<string, Promise<WorkflowAdvisory[]>>();
  private results = new Map<string, WorkflowAdvisory[]>();
  private abort = new AbortController();
  constructor(deps: Dependencies) { this.deps = deps; }
  private settingsPath() { return join(this.deps.config().stateRoot, 'workflow-settings.json'); }
  settings(): WorkflowSettings {
    const path = this.settingsPath(), raw = existsSync(path) ? readJson(path) : {};
    return { ...workflowSettingsSchema.parse(raw), revision: hash(stable(raw)), repositories:this.deps.config().repositories.map(r=>({id:r.id,path:r.path,name:r.name})) };
  }
  guidanceEnabled() { try { return this.settings().enabled; } catch { return false; } }
  saveSettings(params: Json): WorkflowSettings {
    if (params.revision !== this.settings().revision) throw new WorkbenchError('workflow_settings_changed', '开发流程设置已更新，请重新打开');
    const next = workflowSettingsSchema.parse(params), path = this.settingsPath(), previous = existsSync(path) ? readJson(path) : {};
    atomicJson(path, { ...previous, ...next }); this.checks.clear(); this.results.clear(); return this.settings();
  }
  usage(params: Json, parent?: Json | null): WorkspaceUsage | undefined {
    if (!params.purpose) {
      if (params.requirementWorkspaceIds?.length) throw new WorkbenchError('workspace_purpose_required', '指定需求来源时，请同时指定工作区用途');
      return undefined;
    }
    const purpose = params.purpose;
    if (!['development', 'test-integration', 'diagnostic'].includes(purpose)) throw new WorkbenchError('workspace_purpose_invalid', '工作区用途无效');
    const inherited = readWorkspaceUsage(parent?.usage);
    if (params.requirementWorkspaceIds === undefined && purpose === 'development' && inherited && parent
      && !Object.keys(params.baseRefs || {}).length && !params.rootBaseRef) {
      return { version:1, purpose, requirements:inherited.purpose==='development'?[workspaceSource(parent as any)]:inherited.requirements, recordedAt:new Date().toISOString() };
    }
    if (params.requirementWorkspaceIds === undefined && purpose === 'test-integration' && parent) {
      // Retain known source identities even if their worktrees disappeared.
      // Advisory metadata must not redirect a retry or bind a reused ID.
      const requirements = inherited?.purpose === 'development' ? [workspaceSource(parent as any)] : inherited?.requirements || [];
      return { version:1, purpose, requirements, recordedAt:new Date().toISOString() };
    }
    const ids = params.requirementWorkspaceIds ?? (purpose === 'test-integration' && parent ? inherited?.purpose === 'test-integration' ? inherited.requirements.map(r => r.id) : [parent.id] : []);
    if (!Array.isArray(ids) || ids.length > 32 || ids.some(id => typeof id !== 'string' || !id)) throw new WorkbenchError('workspace_requirements_invalid', '需求来源无效');
    const requirements = [...new Set(ids as string[])].sort().map(id => {
      const row = this.deps.directory.get(id), usage = readWorkspaceUsage(row.usage);
      if (!row.managed || row.id === 'main' || row.state !== 'active' || usage && usage.purpose !== 'development')
        throw new WorkbenchError('workspace_requirement_invalid', '需求来源必须是可用的开发工作区', { workspaceId: id });
      if (params.requirementInstanceKeys?.[id] && params.requirementInstanceKeys[id] !== workspaceInstanceKey(row as any))
        throw new WorkbenchError('workspace_identity_changed', '需求工作区已被替换，请重新选择');
      // Inherited source identities must never silently follow an ID to a new instance.
      const saved = inherited?.requirements.find(r => r.id === id);
      if (params.requirementWorkspaceIds === undefined && saved && saved.instanceKey !== workspaceInstanceKey(row as any))
        throw new WorkbenchError('workspace_identity_changed', '原需求工作区已被替换，请明确选择需求来源');
      return workspaceSource(row as any);
    });
    return { version: 1, purpose, requirements, recordedAt: new Date().toISOString() };
  }
  saveUsage(params: Json) {
    const row = this.deps.directory.get(String(params.workspaceId || ''));
    if (!row.managed || row.state !== 'active' || params.instanceKey !== workspaceInstanceKey(row as any)) throw new WorkbenchError('workspace_identity_changed', '工作区已变化，请重新打开');
    if (params.revision !== hash(stable(row.usage || null))) throw new WorkbenchError('workspace_usage_changed', '工作区用途已更新，请重新打开');
    const usage = params.purpose === null ? undefined : this.usage(params);
    if (usage?.requirements.some(r => r.instanceKey === workspaceInstanceKey(row as any))) throw new WorkbenchError('workspace_requirement_invalid', '工作区不能引用自身作为需求来源');
    row.usageHistory = [...(Array.isArray(row.usageHistory) ? row.usageHistory : []), { at: new Date().toISOString(), previous: row.usage || null, next: usage || null }];
    if (usage) row.usage = { ...readWorkspaceUsage(row.usage), ...usage }; else delete row.usage;
    this.deps.records.save(row, false); this.checks.clear(); this.results.clear(); return row;
  }
  async defaultBase(repo: Repository, usage: WorkspaceUsage | undefined, production: Json = {}): Promise<string | null> {
    if (!usage || usage.purpose === 'diagnostic' || !this.guidanceEnabled()) return null;
    const settings = this.settings();
    const source = repositoryPath(this.deps.config(), repo), git = new Git(source, this.deps.config().gitTimeout);
    const refs = usage.purpose === 'test-integration'
      ? [settings.testBranches[source] || settings.testBranches[repo.path] || settings.testBranches[repo.id] || settings.testBranches['*'] || 'origin/test']
      : [production[source] || production[repo.path] || production[repo.id] || 'origin/main', ...(!production[source] && !production[repo.path] && !production[repo.id] ? ['origin/master'] : [])];
    for (const ref of refs) { try { await git.commit(ref); return ref; } catch { /* No matching ref: preserve the legacy default and advise. */ } }
    return null;
  }
  /** No Git is needed for creation/status hints. A failed hint must not turn a completed creation into a failure. */
  advisories(row: Json): WorkflowAdvisory[] {
    const usage = readWorkspaceUsage(row.usage);
    if (!usage) return [];
    if (!this.settings().enabled) return [];
    const fallback: WorkflowAdvisory[] = row.workflowDefaultFallbacks?.length ? [{ code:'workflow_default_unavailable', message:`${row.workflowDefaultFallbacks.join('、')}：引导所用引用不存在，已保留原创建默认值；请核对返回的 baseRef/baseSha。` }] : [];
    const ids = usage.requirements.map(r => r.id);
    if (usage.purpose === 'test-integration') return [...fallback,{ code: 'test_integration_carrier', message: ids.length ? `测试集成载体；继续需求开发请使用 ${ids.join('、')}。上线状态按需求来源核对。` : '测试集成载体；尚未指定需求来源，上线状态暂不能确认。', requirementWorkspaceIds: ids }];
    const parent = row.lineage?.parent;
    if (usage.purpose === 'development' && parent) {
      try { const source=this.deps.directory.get(parent.id);if(workspaceInstanceKey(source as any)===parent.instanceKey&&readWorkspaceUsage(source.usage)?.purpose === 'test-integration') return [...fallback,{ code: 'development_from_carrier', message: '父工作区是测试集成载体；继续原需求时建议使用它记录的需求开发工作区。' }]; } catch { /* Retain historical provenance. */ }
    }
    return usage.purpose === 'diagnostic' ? [{ code: 'diagnostic_carrier', message: '排查验证载体；独立修复需回收到需求开发工作区，或明确改为需求开发。' }] : fallback;
  }
  async snapshot(row: Json, production: Json = {}) {
    return Promise.all(row.repositories.map(async (repo: Json) => {
      const {commonDir} = await readActivityHead(repo.sourcePath), settings = this.settings();
      const testRef = settings.testBranches[repo.sourcePath] || settings.testBranches[repo.repoPath] || settings.testBranches[repo.id] || settings.testBranches['*'] || 'origin/test';
      const productionRef = production[repo.sourcePath] || production[repo.repoPath] || production[repo.id] || 'origin/main';
      return { repositoryId: repo.id, testRef, testSha: await readActivityReference(commonDir, testRef), productionRef, productionSha: await readActivityReference(commonDir, productionRef) };
    }));
  }
  /** Read only on selected detail; coalesce by concrete heads/ref tips. Never scans the roster. */
  async inspect(row: Json, production: Json = {}, onReady?:()=>void): Promise<WorkflowAdvisory[]> {
    if (readWorkspaceUsage(row.usage)?.purpose !== 'development' || !this.guidanceEnabled()) return [];
    const facts = await Promise.all(row.repositories.map(async (repo: Json) => {
      const head = await readActivityHead(repo.worktreePath), testRef = this.settings().testBranches[repo.sourcePath] || this.settings().testBranches[repo.repoPath] || this.settings().testBranches[repo.id] || this.settings().testBranches['*'] || 'origin/test';
      const selectedProduction=production[repo.sourcePath] || production[repo.repoPath] || production[repo.id];
      return { repo, head: head.head, testRef, test: await readActivityReference(head.commonDir, testRef), production: await readActivityReference(head.commonDir, selectedProduction || 'origin/main') || (!selectedProduction ? await readActivityReference(head.commonDir, 'origin/master') : undefined) };
    }));
    const key = hash(stable([workspaceInstanceKey(row as any), row.usage, await this.scopeKey(row), facts]));
    let result = this.checks.get(key);
    if (!result) {
      result = withBackgroundGit(async () => {
        const warnings: WorkflowAdvisory[] = [];
        const deadline=Date.now()+8000;
        for (const { repo, head, test, testRef, production: prod } of facts) {
          if (!head || !test || !prod || !repo.baseSha) continue;
          const git = new Git(repo.worktreePath, this.deps.config().gitTimeout, deadline, this.abort.signal);
          const knownHeads:string[]=[];
          for(const ref of readWorkspaceUsage(row.usage)?.requirements||[]){
            try {
              const source=this.deps.directory.get(ref.id);
              if(source.state!=='active'||workspaceInstanceKey(source as any)!==ref.instanceKey)continue;
              const member=source.repositories.find((r:Json)=>r.id===repo.id&&canonical(r.sourcePath)===canonical(repo.sourcePath));
              if(!member)continue;
              const observed=await readActivityHead(member.worktreePath);
              knownHeads.push(observed.head||await new Git(member.worktreePath,this.deps.config().gitTimeout,deadline,this.abort.signal).commit('HEAD'));
            } catch { /* Missing sources cannot prove that extra commits belong to this requirement. */ }
          }
          const merges = (await git.run(['log', '--first-parent', '--merges', '--format=%H %P', '--max-count=32', head, '--not', prod])).stdout.trim().split('\n').filter(Boolean);
          // Also cover a child inheriting an existing TEST aggregation at creation.
          if (repo.baseSha === test || row.workflowReferences?.some((r:Json)=>r.repositoryId===repo.id&&r.testSha===repo.baseSha)
            || [testRef, 'refs/remotes/'+testRef].includes(repo.baseRef) && !(await git.run(['merge-base','--is-ancestor',repo.baseSha,test],false)).code) merges.unshift(`${repo.baseSha} ${prod} ${repo.baseSha}`);
          for (const line of merges) {
            const [merge, first, ...parents] = line.split(' ');
            for (const second of parents) {
              if ((await git.run(['merge-base', '--is-ancestor', second, test], false)).code) continue;
              const extra = (await git.run(['rev-list', '--no-merges', '--max-count=12', second, '--not', first, prod, ...knownHeads])).stdout.trim().split('\n').filter(Boolean);
              if (extra.length && !warnings.some(w=>w.repositoryId===repo.id)) warnings.push({ code: 'test_changes_in_development', repositoryId: repo.id, commits: [merge, ...extra], message: `${repo.id}：开发分支合入了测试范围的额外提交，请核对是否属于当前需求；不会阻止继续操作。` });
            }
          }
        }
        return warnings;
      });
      this.checks.set(key, result); if (this.checks.size > 128) { const oldest=this.checks.keys().next().value!;this.checks.delete(oldest);this.results.delete(oldest); }
      void result.then(value=>{this.results.set(key,value);if(!this.abort.signal.aborted)onReady?.();},()=>{});
      void result.catch(() => this.checks.delete(key));
    }
    return onReady ? this.results.get(key)||[] : result;
  }
  async contribution(row: Json, evidence: Array<{ kind: string; sha?: string; repository?: string }>, signal?:AbortSignal): Promise<WorkspaceContribution | undefined> {
    const usage = readWorkspaceUsage(row.usage);
    if (!usage || usage.purpose === 'development') return undefined;
    const result: WorkspaceContribution = { unattributed: [], issues: [] };
    const sources: Json[] = [];
    for (const ref of usage.requirements) {
      try { const source = this.deps.directory.get(ref.id); if (source.state !== 'active' || workspaceInstanceKey(source as any) !== ref.instanceKey) throw Error(); sources.push(source); }
      catch { result.issues.push(`需求来源不可用：${ref.displayName}`); }
    }
    for (const repo of row.repositories as Json[]) {
      const own = evidence.filter(e => e.kind === 'commit' && e.sha && e.repository === repo.id).map(e => e.sha!);
      if (!own.length) continue;
      const remaining = new Set(own), git = new Git(row.state === 'removed' ? repo.sourcePath : repo.worktreePath, this.deps.config().gitTimeout, Date.now() + 8000, signal);
      for (const source of sources) {
        const sourceRepo = source.repositories.find((r: Json) => r.id === repo.id && canonical(r.sourcePath) === canonical(repo.sourcePath));
        if (!sourceRepo) continue;
        try {
          const sourceGit = new Git(sourceRepo.worktreePath, this.deps.config().gitTimeout, undefined, signal);
          if (canonical(await sourceGit.root()) !== canonical(sourceRepo.worktreePath)) throw Error();
          if ((await sourceGit.run(['rev-parse','--path-format=absolute','--git-common-dir'])).stdout.trim() !== (await git.run(['rev-parse','--path-format=absolute','--git-common-dir'])).stdout.trim()) throw Error();
          const sourceHead = await sourceGit.commit('HEAD');
          // '-' denotes an equivalent patch, including cherry-picked recovery.
          const cherry = (await git.run(['cherry', sourceHead, row.state === 'removed' ? repo.retainedHead : 'HEAD', repo.baseSha])).stdout.trim().split('\n');
          const different = new Set(cherry.filter(s => s.startsWith('+ ')).map(s => s.slice(2)));
          for (const sha of remaining) if (!different.has(sha)) remaining.delete(sha);
        } catch(error) { if(signal?.aborted)throw error;result.issues.push(`无法核对需求来源：${source.displayName || source.id}/${repo.id}`); }
      }
      for (const sha of remaining) result.unattributed.push({ repositoryId: repo.id, sha });
    }
    return result;
  }
  async scopeKey(row: Json) {
    const usage = readWorkspaceUsage(row.usage);
    if (!usage) return hash('null');
    const sources = await Promise.all(usage.requirements.map(async ref => {
      try {
        const source = this.deps.directory.get(ref.id);
        if (source.state !== 'active' || workspaceInstanceKey(source as any) !== ref.instanceKey) return [ref.instanceKey, 'unavailable'];
        return [ref.instanceKey, await Promise.all(source.repositories.map(async (r: Json) => {const head=await readActivityHead(r.worktreePath);return [r.id,head.head||head.token];}))];
      } catch { return [ref.instanceKey, 'unavailable']; }
    }));
    return hash(stable([usage, sources]));
  }
  async close() { this.abort.abort(); await Promise.allSettled([...this.checks.values()]); }
}
