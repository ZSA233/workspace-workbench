import { constants, existsSync, lstatSync, mkdirSync, readFileSync } from '../io/fs.ts';
import { dirname, join, resolve, sep } from 'node:path';
import { integrationExperimentEnabled } from '../integration-experiment.mjs';
import { integrationRequest, type IntegrationRecord, type IntegrationRepository, type IntegrationSession, type IntegrationSource } from '../../shared/workspace-integration.ts';
import { workspaceInstanceKey } from '../../shared/workspace-lineage.ts';
import type { Workspaces } from './workspaces.ts';
import { Git, withMutationGit } from './git.ts';
import { canonical, hash, stable, WorkbenchError, type Json } from './storage.ts';
import { IntegrationStorage } from './integration-storage.ts';
import { open } from '../io/fs-promises.ts';

const terminal = (r: IntegrationRecord) => ['completed', 'cancelled'].includes(r.state);
const fail = (code: string, message: string): never => { throw new WorkbenchError(code, message); };
const idOf = (row: Json) => workspaceInstanceKey(row as any);

/** Opt-in staging only. Never intercepts ordinary Git, creation or handoff. */
export class WorkspaceIntegration {
  readonly storage: IntegrationStorage;
  private running = new Map<string, Promise<void>>();
  private controllers = new Map<string, AbortController>();
  private cancelling = new Set<string>();
  private closing = false;
  private workspaces: Workspaces;
  private enabled: () => boolean;
  private changed: (id: string) => void;
  constructor(workspaces: Workspaces, enabled = integrationExperimentEnabled, changed: (id: string) => void = () => {}) {
    this.workspaces = workspaces; this.enabled = enabled; this.changed = changed;
    this.storage = new IntegrationStorage(workspaces.config.stateRoot, workspaces.config.configPath);
  }
  capabilities() {
    return { protocol: 1, experimental: true, enabled: this.enabled(), hasRecords: existsSync(this.storage.root), environmentVariable: 'WORKBENCH_EXPERIMENTAL_INTEGRATION' };
  }
  private assertEnabled() { if (!this.enabled() || this.closing) fail('integration_disabled', '实验合并未开启；可查看、取消和清理已有任务'); }
  private git(path: string, signal?: AbortSignal) { return new Git(path, this.workspaces.config.operationTimeout, undefined, signal); }
  private owned(id: string, actor: IntegrationSession) {
    const r = this.storage.get(id);
    if (r.owner.hostWorkspaceId !== actor.hostWorkspaceId) fail('integration_owner_mismatch', '此合并任务不属于当前会话');
    return r;
  }
  private workspace(id: string, instance: string) {
    const row = this.workspaces.get(id);
    if (!row.managed || row.id === 'main' || row.state !== 'active' || idOf(row) !== instance) fail('integration_workspace_changed', '工作区实例已变化或不可用');
    if (row.layout === 'gitlink' || row.repositories.some((repo: Json) => repo.role?.startsWith('gitlink-'))) fail('integration_layout_unsupported', '实验首版仅合并平铺工作区；Gitlink 请继续使用原有 Git 流程');
    return row;
  }
  private async common(git: Git) { return canonical(resolve(git.path, await git.text(['rev-parse', '--git-common-dir']))); }
  private async source(unit: IntegrationRepository, signal?: AbortSignal) {
    const configured = this.workspaces.config.repositories.find(repo => repo.id === unit.id);
    if (!configured || canonical(join(this.workspaces.config.sourceRoot, configured.path)) !== unit.sourcePath) fail('integration_repository_changed', '来源仓库配置已变化，保留任务现场');
    const git = this.git(unit.sourcePath, signal);
    if (await git.root() !== unit.sourcePath || await this.common(git) !== unit.commonDir) fail('integration_repository_changed', '来源仓库身份已变化');
    return git;
  }
  private async clean(git: Git, ignored = false) {
    const out = await git.text(['status', '--porcelain=v1', '--untracked-files=all', ...(ignored ? ['--ignored'] : [])]);
    if (out) fail('integration_dirty', '工作目录存在改动；请自行提交或保留处理，Workbench 不自动暂存或覆盖');
    for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply']) {
      const path = resolve(git.path, await git.text(['rev-parse', '--git-path', name]));
      if (existsSync(path)) fail('integration_git_busy', '已有未完成的 Git 操作，请先处理');
    }
  }
  private async ancestor(git: Git, old: string, head: string) { return !(await git.run(['merge-base', '--is-ancestor', old, head], false)).code; }
  private async target(r: IntegrationRecord, unit: IntegrationRepository, expected = true) {
    const row = this.workspace(r.workspaceId, r.instanceKey), repo = row.repositories.find((repo: Json) => repo.id === unit.id);
    if (!repo || canonical(repo.worktreePath) !== unit.targetPath || canonical(repo.sourcePath) !== unit.sourcePath) fail('integration_workspace_changed', '目标仓库范围或路径已变化');
    const git = this.git(unit.targetPath);
    if (await git.root() !== unit.targetPath || await this.common(git) !== unit.commonDir || await git.text(['symbolic-ref', '-q', 'HEAD'], false) !== unit.targetBranch) fail('integration_repository_changed', '目标仓库身份或分支已变化');
    if (expected && await git.head() !== unit.targetHead) fail('integration_target_changed', '目标已有新提交；临时解决成果已保留，请重新核对或新建合并任务');
    return git;
  }
  private async stage(unit: IntegrationRepository, signal?: AbortSignal) {
    this.storage.assertOwnedPath(unit.stagePath);
    if (!existsSync(unit.stagePath) || lstatSync(unit.stagePath).isSymbolicLink()) fail('integration_stage_missing', '临时合并目录不可用；记录已保留');
    const git = this.git(unit.stagePath, signal);
    if (await git.root() !== unit.stagePath || await this.common(git) !== unit.commonDir || await git.text(['symbolic-ref', '-q', 'HEAD'], false)) fail('integration_stage_changed', '临时合并目录身份已变化，停止操作');
    const registered = await (await this.source(unit, signal)).text(['worktree', 'list', '--porcelain', '-z']);
    if (!registered.split('\0').includes('worktree ' + unit.stagePath)) fail('integration_stage_changed', '临时合并目录不再属于本任务');
    return git;
  }
  private async conflicts(git: Git) {
    const paths = (await git.run(['diff', '--name-only', '--diff-filter=U', '-z'], true, { maxBytes: 512 * 1024 })).stdout.split('\0').filter(Boolean);
    if (paths.length > 128) fail('integration_conflict_limit', '冲突文件超过 128 个；现场已保留，可用 Git 继续处理');
    return paths;
  }
  private async pin(git: Git, ref: string, head: string) {
    const old = await git.text(['rev-parse', '--verify', ref], false);
    if (old && old !== head) fail('integration_ref_changed', '任务保留引用已被其他操作修改');
    if (!old) await git.run(['update-ref', ref, head, '0'.repeat(head.length)]);
  }
  private async resultPin(r: IntegrationRecord, unit: IntegrationRepository, head: string) {
    const git = await this.source(unit), old = await git.text(['rev-parse', '--verify', unit.resultRef], false);
    if (old && !await this.ancestor(git, old, head)) fail('integration_ref_changed', '任务结果引用已变化，保留现场');
    unit.resultHead = head; await this.storage.save(r);
    await git.run(['update-ref', unit.resultRef, head, old || '0'.repeat(head.length)]);
  }
  private view(r: IntegrationRecord) {
    return { ...r, experimental: true, running: this.running.has(r.operationId),
      nextAction: r.state === 'conflict' ? 'resolve_files_then_continue' : r.state === 'ready' ? 'verify_staging_then_apply' : r.state === 'applying' ? 'apply_next_repository' : r.state === 'interrupted' ? 'inspect_then_continue_or_apply' : undefined };
  }
  async request(input: Json, actor: IntegrationSession, sessions: Record<string, IntegrationSession[]> = {}): Promise<Json> {
    const p = integrationRequest.parse(input);
    if (p.action === 'capabilities') return this.capabilities();
    if (p.action === 'list') return { ...this.capabilities(), operations: this.storage.list().filter(r => r.owner.hostWorkspaceId === actor.hostWorkspaceId && (!p.workspaceId || r.workspaceId === p.workspaceId)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100).map(r => this.view(r)) };
    if (p.action === 'start') {
      this.assertEnabled();
      if (!p.requestId || !p.workspaceId || !p.instanceKey || !p.sources?.length) fail('integration_input_missing', '需要请求号、目标实例及来源工作区');
      return this.workspaces.mutations.run(async () => {
        const id = hash(stable([this.workspaces.config.configPath, actor.hostWorkspaceId, p.requestId]));
        const identity = hash(stable([p.workspaceId, p.instanceKey, p.sources, p.repositories || null, !!p.registerOnly]));
        if (existsSync(this.storage.path(id))) {
          const prior = this.owned(id, actor);
          if (prior.identity !== identity) fail('integration_request_conflict', '请求号已用于另一组合并输入');
          return this.view(prior); // Reconciliation is explicit; never replay a start.
        }
        if (!this.workspaces.config.managementEnabled) fail('capability_unavailable', '工作区管理未开启');
        const target = this.workspace(p.workspaceId!, p.instanceKey!);
        this.workspaces.activity.assertIdle(target.id);
        if (this.storage.list().some(r => r.instanceKey === p.instanceKey && !terminal(r))) fail('integration_active', '此目标已有实验合并任务，请继续或取消原任务');
        if (new Set(p.sources!.map(s => s.id)).size !== p.sources!.length || p.sources!.some(s => s.id === target.id)) fail('integration_source_invalid', '不能重复选择来源或合并自身');
        const rows = p.sources!.map(s => this.workspace(s.id, s.instanceKey));
        const sources: IntegrationSource[] = rows.map(row => ({ id: row.id, instanceKey: idOf(row), displayName: row.displayName || row.id, sessions: sessions[idOf(row)] || [] }));
        let selected: Json[] = target.repositories;
        if (p.repositories) {
          if (new Set(p.repositories).size !== p.repositories.length) fail('integration_repository_invalid', '仓库选择重复');
          selected = p.repositories.map(id => target.repositories.find((repo: Json) => repo.id === id) || fail('integration_repository_invalid', '目标仓库不可用：' + id));
        } else for (const source of rows) for (const repo of source.repositories) {
          if (!selected.some(r => r.id === repo.id && canonical(r.sourcePath) === canonical(repo.sourcePath))) fail('integration_scope_mismatch', '来源包含目标范围外的仓库；请明确选择共同仓库，或沿用原有流程添加仓库');
        }
        if (!selected.length || selected.length > 32) fail('integration_repository_invalid', '请选择 1 至 32 个目标仓库');
        const units: IntegrationRepository[] = [];
        for (const repo of selected) {
          const configured = this.workspaces.config.repositories.find(item => item.id === repo.id);
          if (!configured || canonical(join(this.workspaces.config.sourceRoot, configured.path)) !== canonical(repo.sourcePath)) fail('integration_layout_unsupported', '实验首版仅支持已配置的平铺仓库；其他仓库请沿用原流程');
          const matching = rows.flatMap(row => { const member = row.repositories.find((m: Json) => m.id === repo.id && canonical(m.sourcePath) === canonical(repo.sourcePath)); return member ? [{ row, member }] : []; });
          if (!matching.length) continue;
          const git = this.git(repo.worktreePath); await this.clean(git);
          const head = await git.head(), branch = await git.text(['symbolic-ref', '-q', 'HEAD'], false), commonDir = await this.common(git);
          if (!head || !branch || await git.root() !== canonical(repo.worktreePath)) fail('integration_repository_changed', '目标必须是已核验的分支工作目录');
          const index = units.length, sourceHeads = [];
          for (const { row, member } of matching) {
            const sourceGit = this.git(member.worktreePath), sourceHead = await sourceGit.head();
            if (!sourceHead || await sourceGit.root() !== canonical(member.worktreePath) || await this.common(sourceGit) !== commonDir) fail('integration_repository_changed', '来源仓库身份不匹配');
            if (p.registerOnly && !await this.ancestor(git, sourceHead!, head!)) fail('integration_not_included', '尚不能证明来源提交已经合入；此入口仅登记普通 merge／快进的已合入版本');
            sourceHeads.push({ workspaceId: row.id as string, head: sourceHead!, ref: `refs/workbench/integrations/${id}/${index}/source-${sourceHeads.length}` });
          }
          units.push({ id: repo.id, sourcePath: canonical(repo.sourcePath), commonDir, targetPath: canonical(repo.worktreePath), targetBranch: branch, targetHead: head!, stagePath: join(this.storage.root, id, 'trees', String(index)), resultRef: `refs/workbench/integrations/${id}/${index}/result`, sources: sourceHeads, nextSource: 0, state: p.registerOnly ? 'applied' : 'pending', conflicts: [], editablePaths: [], ...(p.registerOnly ? { resultHead: head! } : {}) });
        }
        if (!units.length || sources.some(s => !units.some(u => u.sources.some(ref => ref.workspaceId === s.id)))) fail('integration_scope_mismatch', '所选来源与目标没有可合并的共同仓库');
        const r: IntegrationRecord = { version: 1, operationId: id, requestId: p.requestId!, identity, configPath: this.workspaces.config.configPath, owner: actor, workspaceId: target.id, instanceKey: idOf(target), displayName: target.displayName || target.id, sources, repositories: units, registerOnly: !!p.registerOnly, state: 'preparing', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
        await this.storage.save(r); // Durable intent precedes every Git write.
        this.launch(id);
        return this.view(r);
      });
    }
    if (!p.operationId) fail('integration_input_missing', '需要合并操作号');
    const r = this.owned(p.operationId!, actor);
    if (p.action === 'status') return this.view(r);
    if (p.action === 'history') return { sources: r.sources }; // Host reads are authorized separately.
    if (p.action === 'read-file') return this.readFile(r, p.repositoryId, p.path);
    if (['continue', 'apply', 'write-file'].includes(p.action)) this.assertEnabled();
    return withMutationGit(() => this.workspaces.mutations.run(async () => {
      const current = this.owned(p.operationId!, actor);
      if (p.action === 'cancel') {
        if (current.state === 'completed') return this.view(current);
        this.cancelling.add(current.operationId); this.controllers.get(current.operationId)?.abort();
        await this.running.get(current.operationId);
        const latest = this.owned(current.operationId, actor); latest.state = 'cancelled'; latest.cancelRequested = true;
        await this.storage.save(latest); return this.view(latest);
      }
      if (this.running.has(current.operationId)) fail('integration_running', '合并任务正在处理；请查询状态');
      if (p.action === 'cleanup') return this.cleanup(current);
      if (p.action === 'write-file') return this.writeFile(current, p);
      if (terminal(current)) return this.view(current);
      if (p.action === 'continue') {
        if (!current.registerOnly && current.repositories.some(u => ['applying', 'applied'].includes(u.state))) fail('integration_apply_started', '已经进入应用阶段，请查询并继续应用');
        for (const unit of current.repositories) await this.target(current, unit);
        current.state = 'preparing'; delete current.error; await this.storage.save(current); this.launch(current.operationId);
      } else if (p.action === 'apply') return this.apply(current);
      else fail('integration_action_invalid', '此操作不可用');
      return this.view(current);
    }));
  }
  private launch(id: string) {
    if (this.running.has(id)) return;
    const controller = new AbortController(); this.controllers.set(id, controller);
    const task = Promise.resolve().then(() => withMutationGit(() => this.prepare(id, controller.signal))).finally(() => { this.running.delete(id); this.controllers.delete(id); });
    this.running.set(id, task); void task.catch(() => {});
  }
  private async prepare(id: string, signal: AbortSignal) {
    const r = this.storage.get(id);
    try {
      for (const unit of r.repositories) {
        if (signal.aborted) throw Error('合并已暂停，现场保留');
        this.assertEnabled(); await this.target(r, unit);
        for (const source of r.sources) this.workspace(source.id, source.instanceKey);
        const sourceGit = await this.source(unit, signal);
        for (const source of unit.sources) await this.pin(sourceGit, source.ref, source.head);
        if (r.registerOnly) {
          const target = await this.target(r, unit); await this.clean(target);
          for (const source of unit.sources) if (!await this.ancestor(target, source.head, unit.targetHead)) fail('integration_not_included', '来源提交尚未合入目标');
          continue;
        }
        if (!existsSync(unit.stagePath)) {
          this.storage.assertOwnedPath(unit.stagePath); mkdirSync(dirname(unit.stagePath), { recursive: true, mode: 0o700 });
          await this.storage.save(r);
          await sourceGit.run(['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--detach', unit.stagePath, unit.targetHead]);
        }
        const git = await this.stage(unit, signal);
        if (!await this.ancestor(git, unit.targetHead, (await git.head())!)) fail('integration_stage_changed', '临时分支已脱离合并基线');
        while (unit.nextSource < unit.sources.length) {
          const source = unit.sources[unit.nextSource];
          if (signal.aborted) throw Error('合并已暂停，现场保留');
          if (unit.pendingSource === undefined && !await this.ancestor(git, source.head, (await git.head())!)) {
            await this.clean(git); unit.pendingSource = unit.nextSource; unit.state = 'merging'; await this.storage.save(r);
            const merge = await git.run(['-c', 'core.hooksPath=/dev/null', 'merge', '--no-ff', '--no-commit', '--no-edit', source.head], false);
            unit.conflicts = await this.conflicts(git); unit.editablePaths = [...new Set([...unit.editablePaths, ...unit.conflicts])];
            if (merge.code && !unit.conflicts.length) fail('integration_merge_failed', merge.stderr.trim() || 'Git 合并未完成；请检查临时目录');
          }
          unit.conflicts = await this.conflicts(git); unit.editablePaths = [...new Set([...unit.editablePaths, ...unit.conflicts])];
          if (unit.conflicts.length) { unit.state = 'conflict'; r.state = 'conflict'; await this.storage.save(r); return; }
          const mergeHead = resolve(git.path, await git.text(['rev-parse', '--git-path', 'MERGE_HEAD']));
          if (existsSync(mergeHead)) {
            if ((await git.run(['diff', '--quiet'], false)).code) fail('integration_unstaged', '解决内容尚未暂存；请保存并 git add 后继续');
            if (unit.editablePaths.length && (await git.run(['diff', '--cached', '--check', '--', ...unit.editablePaths], false)).code) fail('integration_resolution_unverified', '解决文件仍有冲突标记或空白错误，请修正后继续');
            await git.run(['-c', 'core.hooksPath=/dev/null', 'commit', '--no-gpg-sign', '-m', `Workbench integration ${r.operationId.slice(0, 12)}: ${source.workspaceId}`]);
          }
          if (!await this.ancestor(git, source.head, (await git.head())!)) fail('integration_merge_incomplete', '尚不能证明来源已合入；请检查临时目录');
          unit.nextSource++; delete unit.pendingSource; await this.storage.save(r);
        }
        await this.clean(git);
        if (unit.editablePaths.length && (await git.run(['diff', '--check', unit.targetHead, 'HEAD', '--', ...unit.editablePaths], false)).code) fail('integration_resolution_unverified', '解决提交仍有冲突标记或空白错误，请修正后重新核对');
        await this.resultPin(r, unit, (await git.head())!); unit.state = 'ready'; await this.storage.save(r);
      }
      r.state = r.registerOnly ? 'completed' : 'ready'; delete r.error; await this.storage.save(r);
    } catch (error) {
      r.state = this.cancelling.has(id) ? 'cancelled' : 'interrupted'; r.error = error instanceof Error ? error.message : String(error); await this.storage.save(r);
    }
  }
  /** One repository per dispatch: the host rechecks actual planning state before
   * each call. Partial publication is journaled, never automatically rolled back. */
  private async apply(r: IntegrationRecord) {
    if (r.registerOnly) fail('integration_not_ready', '来源登记只需继续核验，无需应用代码');
    if (r.repositories.some(u => !['ready', 'applying', 'applied'].includes(u.state) || !u.resultHead)) fail('integration_not_ready', '请先解决所有仓库的冲突，并核验临时目录');
    this.workspaces.activity.assertIdle(r.workspaceId);
    try {
      // Check all remaining targets before the first write in this dispatch.
      for (const unit of r.repositories.filter(u => u.state !== 'applied')) {
        const git = await this.target(r, unit, false), head = (await git.head())!;
        if (unit.state === 'applying' && await this.ancestor(git, unit.resultHead!, head)) continue;
        if (head !== unit.targetHead && head !== unit.resultHead) fail('integration_target_changed', '目标已有新提交；临时解决成果已保留，请重新核对或新建任务');
        await this.clean(git);
        if (!unit.cleaned) {
          const stage = await this.stage(unit); await this.clean(stage);
          if (await stage.head() !== unit.resultHead) fail('integration_stage_changed', '临时目录有新的提交，请重新核对后再应用');
        }
        if (await (await this.source(unit)).text(['rev-parse', '--verify', unit.resultRef], false) !== unit.resultHead) fail('integration_ref_changed', '合并结果保留引用已变化');
      }
      const unit = r.repositories.find(u => u.state !== 'applied');
      if (unit) {
        const git = await this.target(r, unit, false), head = (await git.head())!;
        if (unit.state !== 'applying' || !await this.ancestor(git, unit.resultHead!, head)) {
          if (head !== unit.targetHead && head !== unit.resultHead) fail('integration_target_changed', '目标版本已变化');
          await this.clean(git); unit.state = 'applying'; r.state = 'applying'; await this.storage.save(r);
          await git.run(['-c', 'core.hooksPath=/dev/null', 'merge', '--ff-only', '--no-edit', unit.resultHead!]);
          if (await git.head() !== unit.resultHead) fail('integration_apply_uncertain', '目标结果需要核对；请查询原操作号');
        }
        unit.state = 'applied'; await this.storage.save(r); this.changed(r.workspaceId);
      }
      r.state = r.repositories.every(u => u.state === 'applied') ? 'completed' : 'applying'; delete r.error; await this.storage.save(r);
    } catch (error) { r.state = 'interrupted'; r.error = error instanceof Error ? error.message : String(error); await this.storage.save(r); }
    return this.view(r);
  }
  private async fileContext(r: IntegrationRecord, repositoryId?: string, path?: string) {
    const unit = r.repositories.find(u => u.id === repositoryId);
    if (!unit || !path || !unit.editablePaths.includes(path) || path.split(/[\\/]/).some(p => ['..', '.git', '.workspace'].includes(p)) || path.startsWith('/')) fail('integration_file_unavailable', '只可编辑本任务的冲突文件');
    const git = await this.stage(unit!); const absolute = resolve(unit!.stagePath, path!);
    if (!absolute.startsWith(unit!.stagePath + sep)) fail('integration_file_unavailable', '冲突文件越界');
    for (let p = absolute; p !== unit!.stagePath; p = dirname(p)) if (existsSync(p) && lstatSync(p).isSymbolicLink()) fail('integration_file_unavailable', '请使用 Git 处理符号链接冲突');
    if (!existsSync(absolute) || !lstatSync(absolute).isFile() || lstatSync(absolute).size > 512 * 1024) fail('integration_file_unavailable', '文件缺失、为二进制或超过 512 KiB；请在临时目录用 Git 处理');
    const bytes = readFileSync(absolute);
    if (bytes.includes(0) || !Buffer.from(bytes.toString('utf8')).equals(bytes)) fail('integration_file_unavailable', '请在临时目录用 Git 处理非 UTF-8 文本冲突');
    return { unit: unit!, git, absolute, bytes, stat: lstatSync(absolute) };
  }
  private async readFile(r: IntegrationRecord, repositoryId?: string, path?: string) {
    const { bytes } = await this.fileContext(r, repositoryId, path); return { content: bytes.toString('utf8'), revision: hash(bytes) };
  }
  private async writeFile(r: IntegrationRecord, p: Json) {
    if (terminal(r) || this.running.has(r.operationId) || r.repositories.some(u => ['applying', 'applied'].includes(u.state))) fail('integration_file_locked', '当前阶段不可编辑冲突文件');
    const { unit, git, absolute, bytes, stat } = await this.fileContext(r, p.repositoryId, p.path);
    if (p.revision !== hash(bytes) || typeof p.content !== 'string' || Buffer.byteLength(p.content) > 512 * 1024 || p.content.includes('\0')) fail('integration_file_changed', '文件已更新或内容超限，请重新读取');
    const file = await open(absolute, constants.O_RDWR | (constants.O_NOFOLLOW || 0));
    try {
      const opened = await file.stat();
      if (opened.dev !== stat.dev || opened.ino !== stat.ino || hash(await file.readFile()) !== p.revision) fail('integration_file_changed', '文件已更新，请重新读取');
      const content = Buffer.from(p.content);
      for (let offset = 0; offset < content.length;) { const written = await file.write(content, offset, content.length - offset, offset); if (!written.bytesWritten) fail('integration_file_changed', '文件未能写完，保留现场'); offset += written.bytesWritten; }
      await file.truncate(content.length); await file.sync();
    } finally { await file.close(); }
    await git.run(['add', '--', p.path]); unit.conflicts = await this.conflicts(git); await this.storage.save(r);
    return { ...await this.readFile(r, p.repositoryId, p.path), operation: this.view(r) };
  }
  private async cleanup(r: IntegrationRecord) {
    if (!terminal(r)) fail('integration_cleanup_active', '请先完成或取消此任务');
    for (const unit of r.repositories) {
      if (unit.cleaned) continue;
      if (existsSync(unit.stagePath)) {
        const git = await this.stage(unit); await this.clean(git, true);
        await this.resultPin(r, unit, (await git.head())!);
        await (await this.source(unit)).run(['worktree', 'remove', unit.stagePath]);
      }
      unit.cleaned = true; await this.storage.save(r);
    }
    return this.view(r);
  }
  async close() { this.closing = true; for (const controller of this.controllers.values()) controller.abort(); await Promise.allSettled(this.running.values()); }
}
