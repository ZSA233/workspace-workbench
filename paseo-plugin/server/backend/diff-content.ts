import {workspaceInstanceKey} from '../../shared/workspace-lineage.ts';
import {contextRequest,readDiffContext} from './diff-context.ts';
import { comparisonKey } from '../../shared/comparison.ts';
import { lstat } from '../io/fs-promises.ts';
import { join } from 'node:path';
import { Git, withBackgroundGit } from './git.ts';
import { validateDiffPath } from './file-diff.ts';
import { hash, stable, WorkbenchError, type Json } from './storage.ts';
import type { Workspaces } from './workspaces.ts';
import type { ObservationCache } from './cache.ts';
import type { ObservationScheduler } from './observation-scheduler.ts';
import { SyntaxService } from './syntax-service.ts';
import { highlightDiff, patchCoordinates } from './diff-syntax.ts';

export class DiffContent {
  readonly syntax=new SyntaxService();
  private workspaces: Workspaces;
  private cache: ObservationCache;
  private scheduler: ObservationScheduler;
  constructor(workspaces: Workspaces, cache: ObservationCache, scheduler: ObservationScheduler) { this.workspaces = workspaces; this.cache = cache; this.scheduler = scheduler; }
  private verifyWorkspace(workspace:Json){const current=this.workspaces.get(workspace.id);if(current.state==='removed'||workspaceInstanceKey(current as Json&{id:string})!==workspaceInstanceKey(workspace as Json&{id:string}))throw new WorkbenchError('workspace_instance_changed','The original workspace no longer exists');}
  async identify(params: Json) {
    if (typeof params.path !== 'string' || !params.path) throw new WorkbenchError('path_required', 'Diff path is required');
    validateDiffPath(params.path);
    if (params.oldPath != null && typeof params.oldPath !== 'string') throw new WorkbenchError('path_invalid', 'Previous path must be a string');
    if (params.oldPath) validateDiffPath(params.oldPath);
    const { workspace, repo, path } = await this.workspaces.observationRecords.request('context', { workspaceId: String(params.workspaceId || ''), repository: params.repoPath || params.repositoryId || '' });
    if(params.workspaceInstance&&params.workspaceInstance!==workspaceInstanceKey(workspace))throw new WorkbenchError('workspace_instance_changed','The original workspace no longer exists');
    const scope = String(params.scope || 'branch');
    if (scope === 'commit' && (typeof params.commitSha !== 'string' || !params.commitSha)) throw new WorkbenchError('commit_required', 'Commit is required');
    if (!['working', 'branch', 'commit', 'compare'].includes(scope)) throw new WorkbenchError('scope_invalid', 'Unsupported diff scope');
    if (scope === 'compare' && ![params.comparison?.leftSha, params.comparison?.toSha].every(value => typeof value === 'string' && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(value))) throw new WorkbenchError('comparison_invalid', 'Frozen comparison endpoints are required');
    if(params.readKind!==undefined&&params.readKind!=='context')throw new WorkbenchError('diff_kind_invalid','Unsupported content kind');
    if(params.readKind==='context'){if(scope!=='compare')throw new WorkbenchError('context_unsupported','Context requires a frozen comparison');contextRequest(params.context);}
    const token = this.scheduler.token(path, scope === 'working' ? 'working' : 'refs');
    const immutable = scope === 'compare' || scope === 'commit' && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(String(params.commitSha || ''));
    const identity = stable({ workspace: workspace.id, workspaceInstance:workspaceInstanceKey(workspace), repository: path, record: repo, scope, path: params.path, contextLines:80, oldPath: params.oldPath || null, commit: params.commitSha || null, comparison: comparisonKey(params.comparison), ...(params.readKind==='context'?{readKind:'context',context:contextRequest(params.context)}:{}) });
    return { workspace, repo, path, scope, token, immutable, identity, key: `diff-content:syntax-v1:${identity}`, taskKey: `${identity}:${immutable ? '' : token}` };
  }
  async read(params: Json, deadline: number, signal?: AbortSignal): Promise<Json> {
    const context = await this.identify(params);
    const { workspace, repo, path, scope, token, immutable, key } = context;
    if(params.readKind==='context'){
      const patch=await this.read({...params,readKind:undefined,context:undefined},deadline,signal);
      const git=new Git(path,this.workspaces.config.gitTimeout,deadline,signal,true);
      return this.cache.read(key,context.identity,async()=>{const slice=await readDiffContext(git,patch,params,this.cache,this.workspaces.config.maxDiffBytes);const syntax=await highlightDiff(this.workspaces,this.syntax,workspace,git,patch,slice.lines,signal);this.verifyWorkspace(workspace);return {...slice,syntax,observation:{state:'ready',immutableIdentity:hash(context.identity)}};},true,true,{workspaceId:workspace.id,repoPath:path});
    }
    const file = immutable ? null : await lstat(join(path, params.path)).catch(() => null);
    const fingerprint = immutable ? context.identity : `${token}:${file?.ino}:${file?.mtimeMs}:${file?.ctimeMs}:${file?.size}`;
    const cached = this.cache.peek(key, fingerprint);
    if (cached) return { ...cached, cacheHit: true };
    const git = new Git(path, this.workspaces.config.gitTimeout, deadline, signal, true);
    if (await git.root() !== path) throw new WorkbenchError('repository_root_mismatch', 'Expected the recorded worktree root');
    const base = scope === 'compare' ? params.comparison.leftSha : scope === 'branch' ? repo.baseSha || (await git.upstream())[1] : null;
    const value = await this.cache.read(key, fingerprint, async () => {
      const diff = await git.diff(scope, params.path, base, scope === 'compare' ? params.comparison.toSha : params.commitSha, { oldPath: params.oldPath, maxBytes: this.workspaces.config.maxDiffBytes });
      const observedAt = new Date().toISOString();
      const result:Json={ schemaVersion: 'workspace.workbench/v1', workspaceId: workspace.id, repoPath: repo.repoPath, scope, path: params.path, contextLines:80,
        oldPath:'oldPath' in diff?diff.oldPath:params.oldPath, head: diff.head, baseSha: diff.left, left: diff.left, right: diff.right, patch: diff.patch, patchDigest:hash(diff.patch),
        binary: /^Binary files .* differ$|^GIT binary patch$/m.test(diff.patch), truncated: diff.truncated, readBytes: diff.bytes,
        observation: { state: 'ready', observedAt, ...(immutable ? { immutableIdentity: context.identity } : { validationKey: `${path}#${scope === 'working' ? 'working' : 'refs'}`, validationToken: token, validationDependencies: { [`${path}#${scope === 'working' ? 'working' : 'refs'}`]: token } }) } };
      result.syntax=await highlightDiff(this.workspaces,this.syntax,workspace,git,result,patchCoordinates(result.patch),signal);
      this.verifyWorkspace(workspace);
      if(!immutable){const after=await lstat(join(path,params.path)).catch(()=>null);if(file?.ino!==after?.ino||file?.mtimeMs!==after?.mtimeMs||file?.ctimeMs!==after?.ctimeMs||file?.size!==after?.size)result.syntax={...result.syntax,left:{},right:{},state:'plain',reason:'source_changed'};}
      return result;
    }, true, true, { workspaceId: workspace.id, repoPath: path });
    // Watching prepares in the background; content does not wait for an index scan.
    void withBackgroundGit(() => this.scheduler.track(workspace.id, path)).catch(() => {});
    return value;
  }
}
