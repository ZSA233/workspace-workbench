import { executeLocal } from "../server/backend/local-execution.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  realpathSync,
  mkdirSync,
  chmodSync,
  existsSync,
  writeFileSync,
  readFileSync,
  rmSync,
  renameSync,
  symlinkSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { loadConfig } from "../server/backend/config.ts";
import { Service } from "../server/backend/service.ts";
import { Git, gitDiagnostics } from "../server/backend/git.ts";
import { ObservationCache } from "../server/backend/cache.ts";
import { WorkspaceActivityIndex } from "../server/backend/workspace-activity.ts";
import { activityHeadToken } from '../server/backend/activity-head.ts';
import { type Json, WorkbenchError } from "../server/backend/storage.ts";
async function prepareRuntime(service: Service, params: Json): Promise<Json> {
  try { return await service.handle("workspace.prepare", params); }
  catch(error) {
    if(!(error instanceof WorkbenchError) || error.code !== 'operation_pending') throw error;
    const details=error.details as Json;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const task=await service.handle('workspace.prepare.task',{action:'status',operationId:details.operationId});
      if(task.state==='ready') return task.repositories[0].result;
      if(!['queued','running'].includes(task.state)) throw Error(JSON.stringify(task));
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    throw Error('Runtime preparation did not finish');
  }
}
import { observationTimingFromWire, readBudgetMs, resolveObservationTiming } from "../shared/observation-timing.ts";

export function fixture(extra: Json = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "wb-node-")));
  for (const name of ["one", "two", "three"]) {
    const path = join(root, name);
    mkdirSync(path);
    for (const args of [
      ["init", "-q"],
      ["config", "user.email", "test@example.invalid"],
      ["config", "user.name", "Test"],
    ])
      git(path, args);
    writeFileSync(join(path, "README.md"), "initial\n");
    git(path, ["add", "."]);
    git(path, ["commit", "-qm", "initial"]);
  }
  const configPath = join(root, "project.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      schemaVersion: 1,
      sourceRoot: root,
      stateRoot: join(root, "state"),
      workspaceRoot: join(root, "workspaces"),
      socketPath: join(root, "s.sock"),
      project: { id: "fixture", displayName: "Fixture" },
      repositories: ["one", "two", "three"].map((id) => ({ id, path: id })),
      discovery: { mode: "manual" },
      management: { enabled: true },
      agent: { provider: "paseo" },
      ...extra,
    }),
  );
  return { root, configPath, config: loadConfig(configPath) };
}
export function git(path: string, args: string[]) {
  const r = spawnSync("git", ["-C", path, ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
test("observation timing derives one consistent downstream budget", () => {
  const timing = resolveObservationTiming({ gitTimeoutSeconds: 30 });
  assert.equal(timing.gitTimeoutSeconds, 30);
  assert.equal(timing.observationTimeoutSeconds, 35);
  assert.equal(timing.observationTimeoutMs, 35_000);
  assert.equal(timing.bridgeTimeoutMs, 37_000);
  assert.equal(timing.clientRefreshTimeoutMs, 38_000);
  assert.equal(timing.clientQueryStaleTimeMs, 1_500);
  assert.equal(timing.staleWindowsMs.detail, timing.refreshIntervalsMs.detail * 3);
  assert.deepEqual(timing.followUpDelaysMs, [250, 1_000, 3_000]);
  assert.equal(timing.foregroundGitTimeoutMs, 4_500);
  assert.equal(readBudgetMs("workspace.list", timing), 3_000);
  assert.equal(readBudgetMs("repository.changes", timing), 5_000);
  assert.throws(
    () => resolveObservationTiming({ gitTimeoutSeconds: 30, observationTimeoutSeconds: 34.9 }),
    /at least 35 seconds/,
  );
  const changed = resolveObservationTiming({ gitTimeoutSeconds: 10 });
  assert.equal(changed.observationTimeoutSeconds, 15);
  assert.equal(changed.bridgeTimeoutMs, 17_000);
  assert.equal(changed.clientRefreshTimeoutMs, 18_000);
});

test("older timing payloads receive bounded read defaults", () => {
  const timing = resolveObservationTiming({ gitTimeoutSeconds: 30 });
  const wire = { ...timing } as Record<string, unknown>;
  delete wire.foregroundGitTimeoutMs;
  delete wire.backendHealthTimeoutMs;
  delete wire.readBudgetsMs;
  delete wire.cleanupReserveMs;
  const parsed = observationTimingFromWire(wire);
  assert.equal(parsed.foregroundGitTimeoutMs, 4_500);
  assert.equal(parsed.readBudgetsMs.list, 3_000);
});

test("workspace activity waits for user demand and reuses fresh persisted checks", async () => {
  const f = fixture();
  let service = new Service(f.config);
  try {
    const beforeCommands = gitDiagnostics().commands;
    const initial = await service.handle("workspace.list", { includeRemoved: true });
    assert.equal(gitDiagnostics().commands, beforeCommands, "the roster response must not wait for Git");
    assert.equal(initial.observation.validationKey, "roster");
    assert.ok(initial.workspaces.every((workspace: Json) => workspace.latestCommitAt === null));
    assert.equal(service.observation.activity.health().headChecks,0);
    await service.handle('workspace.activity',{action:'view',viewId:'initial-main',sequence:1,selectedWorkspaceId:'main'});
    await waitForActivity(() => service.observation.activity.health().headChecks >= 3
      && service.observation.activity.health().jobs === 0);
    const expected = ["one", "two", "three"].map(name => git(join(f.root, name), ["show", "-s", "--format=%cI", "HEAD"]))
      .sort((left, right) => Date.parse(right) - Date.parse(left))[0];
    const after = await service.handle("workspace.list", { includeRemoved: true });
    assert.equal(after.workspaces.find((workspace: Json) => workspace.id === "main").latestCommitAt, expected);
    assert.equal(after.workspaces.find((workspace: Json) => workspace.id === "main").latestCommitState, "ready");
    const updates = await service.handle('workspace.activity', {action: 'view', viewId: 'main-panel', sequence: 1, cursor: initial.activitySnapshot});
    assert.equal(updates.reset, false);
    assert.equal(updates.updates.find((row: Json) => row.workspaceId === 'main').latestCommitAt, expected);

    const before = service.observation.activity.health();
    const cached = await service.handle("workspace.activity", { action: "start", scanId: "scan-cached", workspaceIds: ["main"] });
    assert.equal(cached.state, "complete");
    assert.equal(cached.total, 0);
    for (let sequence = 2; sequence <= 21; sequence++) {
      const current = await service.handle('workspace.activity', {
        action: 'view', viewId: 'main-panel', sequence, cursor: after.activitySnapshot,
        selectedWorkspaceId: 'main', visibleWorkspaceIds: sequence % 2 ? ['main'] : [],
      });
      assert.deepEqual(current.updates, []);
    }
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(service.observation.activity.health().headChecks, before.headChecks);
    assert.equal(service.observation.activity.health().gitCommands, before.gitCommands);
    await service.close();
    service = new Service(f.config);
    const restored = await service.handle("workspace.list", { includeRemoved: true });
    assert.equal(restored.workspaces.find((workspace: Json) => workspace.id === "main").latestCommitAt, expected);
  } finally {
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

async function waitForActivity(predicate: () => boolean) {
  const deadline = Date.now() + 8_000;
  while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 15));
  assert.ok(predicate(), 'Workspace activity did not reach the expected state');
}

test("cancelling a workspace activity scan stops its queued repository lookups", async () => {
  const f = fixture();
  const activity = new WorkspaceActivityIndex(f.config);
  try {
    activity.cancel("close-before-start");
    assert.equal(activity.start("close-before-start", [{ id: "workspace", repositories: [{ worktreePath: join(f.root, "one") }] }]).state, "cancelled");
    const paths = Array.from({ length: 40 }, (_, index) => {
      const path = join(f.root, `activity-alias-${index}`);
      symlinkSync(join(f.root, "one"), path, "dir");
      return path;
    });
    const beforeCommands = gitDiagnostics().commands;
    const started = activity.start("cancel-scan", [{ id: "workspace", repositories: paths.map((worktreePath) => ({ worktreePath })) }]);
    assert.equal(started.state, "running");
    assert.equal(activity.cancel("cancel-scan").state, "cancelled");
    await activity.close();
    assert.equal(activity.status("cancel-scan").state, "cancelled");
    assert.ok(gitDiagnostics().commands - beforeCommands <= 1, "cancelling should not drain the remaining repository queue");
  } finally {
    await activity.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('Git ref events publish independent Workspaces while keeping a multi-repository Workspace together', async () => {
  const f = fixture(), activity = new WorkspaceActivityIndex(f.config);
  const paths = ['one', 'two', 'three'].map(id => join(f.root, id));
  const rows = [
    { id: 'multi', repositories: paths.slice(0, 2).map(worktreePath => ({ worktreePath })) },
    { id: 'independent', repositories: [{ worktreePath: paths[2] }] },
  ];
  const finish = (id: string) => waitForActivity(() => activity.status(id).state !== 'running');
  const original = Git.prototype.run;
  let release: (() => void) | undefined;
  try {
    activity.reconcileWorkspaces(rows);
    activity.start('initial', rows);
    await finish('initial');
    const old = activity.summary(rows[0]).latestCommitAt;
    for (const path of paths) {
      const result = spawnSync('git', ['-C', path, 'commit', '--allow-empty', '-qm', 'new HEAD'], {
        env: { ...process.env, GIT_AUTHOR_DATE: '2030-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2030-01-01T00:00:00Z' }, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    }
    let waiting = false;
    Git.prototype.run = async function(...args: Parameters<Git['run']>) {
      if (this.path === paths[1] && args[0][0] === 'show') {
        waiting = true;
        await new Promise<void>(resolve => { release = resolve; });
      }
      return original.apply(this, args);
    };
    activity.refsChanged(paths.map(path => join(path, '.git', git(path, ['symbolic-ref', 'HEAD']))), paths);
    activity.start('changed', rows);
    await waitForActivity(() => waiting && Date.parse(activity.summary(rows[1]).latestCommitAt || '') === Date.parse('2030-01-01'));
    assert.equal(activity.summary(rows[0]).latestCommitAt, old, 'the slow repository holds only its own Workspace');
    release!();
    await finish('changed');
    assert.equal(Date.parse(activity.summary(rows[0]).latestCommitAt!), Date.parse('2030-01-01'));
    Git.prototype.run = original;

    const before = activity.health().gitCommands;
    activity.start('manual-refresh', rows, true);
    await finish('manual-refresh');
    assert.equal(activity.health().gitCommands - before, 3);
    renameSync(join(paths[0], '.git'), join(paths[0], '.git-away'));
    activity.start('failed-read', rows, true);
    await finish('failed-read');
    assert.equal(activity.summary(rows[0]).latestCommitState, 'partial');
    assert.equal(Date.parse(activity.summary(rows[0]).latestCommitAt!), Date.parse('2030-01-01'));
    assert.equal(activity.start('retry-too-soon', rows).total, 0);
  } finally {
    release?.();
    Git.prototype.run = original;
    await activity.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('HEAD validation covers packed branch refs, linked worktrees and detached commits', async () => {
  const f = fixture(), repo = join(f.root, 'one'), linked = join(f.root, 'linked');
  try {
    git(repo, ['pack-refs','--all']); const before = await activityHeadToken(repo);
    git(repo, ['worktree','add','-q','-b','linked-proof', linked, 'HEAD']);
    const token = await activityHeadToken(linked);
    git(linked, ['commit','--allow-empty','-qm','linked HEAD changed']);
    assert.notEqual(await activityHeadToken(linked), token); assert.equal(await activityHeadToken(repo), before);
    git(linked, ['checkout','--detach','-q']); const detached = await activityHeadToken(linked);
    git(linked, ['commit','--allow-empty','-qm','detached HEAD changed']);
    assert.notEqual(await activityHeadToken(linked), detached);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test("project config rejects an observation budget below the derived minimum", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "wb-config-"))),
    configPath = join(root, "project.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      schemaVersion: 1,
      project: { id: "invalid", displayName: "Invalid" },
      sourceRoot: root,
      repositories: [],
      limits: { gitTimeoutSeconds: 30, observationTimeoutSeconds: 34 },
    }),
  );
  try {
    assert.throws(
      () => loadConfig(configPath),
      (error: any) => error?.code === "config_invalid" && /at least 35 seconds/.test(error.message),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Git rejects an observation that has already passed its deadline", async () => {
  const f = fixture();
  try {
    await assert.rejects(
      new Git(join(f.root, "one"), 1_000, Date.now() - 1).run(["status"]),
      (error: any) => error?.code === "observation_timeout",
    );
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
test("Node backend preserves public rejection codes and idempotent records", async () => {
  const f = fixture();
  const service = new Service(f.config);
  try {
    for (const [method, params, code] of [
      ["missing.method", {}, "method_not_allowed"],
      ["agent.execute", {}, "agent_provider_required"],
      ["workspace.detail", { workspaceId: "missing" }, "workspace_missing"],
      ["workspace.runtime", { workspaceId: "main" }, "workspace_not_managed"],
      ["workspace.prepare", { workspaceId: "main", repositoryId: "one" }, "capability_unavailable"],
    ] as Array<[string, Json, string]>) {
      await assert.rejects(service.handle(method, params), (error: any) => {
        assert.equal(error.code, code, method);
        return true;
      });
    }
    const request = { requestId: "create-sample-1", name: "sample", repositories: ["one"], baseRefs: { one: "HEAD" } };
    const created = await service.handle("workspace.create", request);
    const repeated = await service.handle("workspace.create", request);
    assert.equal(repeated.requestHash, created.requestHash);
    assert.equal(repeated.createdAt, created.createdAt);
    assert.equal(repeated.operationId, "create-sample-1");
    const operation = await service.handle("workspace.operation.status", { operationId: "create-sample-1" });
    assert.equal(operation.workspaceId, created.id);
    assert.equal(operation.stage, "active");
    await assert.rejects(
      service.handle("workspace.create", { ...request, repositories: ["two"], baseRefs: { two: "HEAD" } }),
      (error: any) => error?.code === "request_identity_conflict",
    );
    const added = await service.handle("workspace.addRepositories", {
      workspaceId: created.id,
      repositories: ["two"],
      baseRefs: { two: "HEAD" },
    });
    assert.equal(added.repositories.length, 2);
    assert.deepEqual(added.addedRepositories, ["two"]);
    assert.deepEqual(added.existingRepositories, []);
    const repeatedAdd = await service.handle("workspace.addRepositories", {
      workspaceId: created.id,
      repositories: ["two"],
      baseRefs: { two: "HEAD" },
    });
    assert.deepEqual(repeatedAdd.addedRepositories, []);
    assert.deepEqual(repeatedAdd.existingRepositories, ["two"]);
    assert.deepEqual(
      JSON.parse(readFileSync(join(added.treePath, ".workspace/manifest.json"), "utf8")).repositories,
      added.repositories,
    );
    const runtime = await service.handle("workspace.runtime", { workspaceId: created.id });
    assert.equal(runtime.repositories.length, 2);
    await assert.rejects(service.handle("review-set.brief", { workspaceIds: [created.id] }), /method is not supported/);
  } finally {
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("Workspace creation prefers exact repository IDs and explains ambiguous aliases before journaling", async () => {
  const f = fixture({ repositories: [
    { id: "compose", path: "one", displayName: "shared" },
    { id: "h5-compose", path: "two", displayName: "compose" },
    { id: "other", path: "three", displayName: "shared" },
  ] });
  const service = new Service(f.config);
  try {
    const request = { requestId: "compose-create", name: "compose-workspace" };
    await assert.rejects(service.handle("workspace.create", { ...request, repositories: ["shared"] }), {
      code: "repository_invalid",
      message: /ambiguous.*absolute source path/i,
      details: { requested: "shared", matches: [
        { id: "compose", path: join(f.root, "one") },
        { id: "other", path: join(f.root, "three") },
      ] },
    });
    await assert.rejects(service.handle("workspace.operation.status", { operationId: request.requestId }), {
      code: "operation_not_found",
      message: /before journaling/i,
    });
    assert.equal(existsSync(join(f.config.treesRoot, request.name)), false);

    const created = await service.handle("workspace.create", {
      ...request, repositories: ["compose"], baseRefs: { compose: "HEAD" },
    });
    assert.deepEqual(created.repositoryIds, ["compose"]);
    assert.equal((await service.handle("workspace.operation.status", { operationId: request.requestId })).stage, "active");

    const nestedPath = join(f.root, "two");
    const added = await service.handle("workspace.addRepositories", {
      workspaceId: created.id, repositories: [nestedPath], baseRefs: { [nestedPath]: "HEAD" },
    });
    assert.deepEqual(added.addedRepositories, ["h5-compose"]);
    assert.equal(service.workspaces.repository(added, "compose").id, "compose");

    const base = git(join(f.root, "one"), ["rev-parse", "HEAD"]);
    const all = await service.handle("workspace.create", {
      name: "all-repositories", baseRefs: { compose: base, [nestedPath]: "HEAD" },
    });
    assert.deepEqual(all.repositoryIds, ["compose", "h5-compose", "other"]);
    assert.deepEqual(all.repositories.slice(0, 2).map((repo: Json) => repo.baseRef), [base, "HEAD"]);
    await assert.rejects(service.handle("workspace.create", {
      name: "ambiguous-base", baseRefs: { shared: "HEAD" },
    }), { code: "request_invalid", message: /baseRefs.*ambiguous.*absolute source path/i });
  } finally {
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("Workspace creation recovery keeps journaled scope and bases after repository aliases change", async (t) => {
  const f = fixture({ repositories: [
    { id: "one", path: "one", displayName: "shared" },
    { id: "two", path: "two" },
  ] });
  let service = new Service(f.config);
  try {
    const materialize = service.workspaces.creation.materialize.bind(service.workspaces.creation);
    t.mock.method(service.workspaces.creation, "materialize", async (plan: Json, workspace: Json) => {
      if (plan.id === "two") throw new WorkbenchError("git_timeout", "injected before worktree creation");
      return materialize(plan, workspace);
    });
    const request = { name: "recover-create", requestId: "recover-create-1", baseRefs: { shared: "HEAD" } };
    await assert.rejects(service.handle("workspace.create", request), { code: "create_failed" });
    const failed = await service.handle("workspace.operation.status", { operationId: request.requestId });
    assert.equal(failed.stage, "create_failed");
    await service.close();

    const config = JSON.parse(readFileSync(f.configPath, "utf8"));
    config.repositories[1].displayName = "shared";
    config.repositories.push({ id: "three", path: "three" });
    writeFileSync(f.configPath, JSON.stringify(config));
    service = new Service(loadConfig(f.configPath));

    const recovered = await service.handle("workspace.create", request);
    assert.equal(recovered.state, "active");
    assert.deepEqual(recovered.repositoryIds, ["one", "two"]);
    assert.deepEqual(recovered.repositories, failed.result.repositories);
  } finally {
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("historical execution reports do not block safe workspace cleanup", async () => {
  const f = fixture(), service = new Service(f.config);
  try {
    const created = await service.handle("workspace.create", { name: "report-receipt", repositories: ["one"] });
    const reviews = join(f.config.stateRoot, "reviews");
    mkdirSync(reviews, { recursive: true });
    writeFileSync(join(reviews, "execution-report.json"), JSON.stringify({
      workspaceId: created.id,
      executionAgentId: "worker",
      report: { status: "ready_for_review", summary: "historical receipt" },
    }));
    await service.handle("workspace.remove", { workspaceId: created.id });
    const preview = await service.handle("workspace.cleanup", { workspaceId: created.id });
    assert.equal(preview.preview, true);
    await service.handle("workspace.cleanup", { workspaceId: created.id, confirm: true });
  } finally {
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("native additions recover partial failures, timeouts, and preserve modified branches", async () => {
  const f = fixture(),
    service = new Service(f.config);
  const original = Git.prototype.run;
  let failure = true;
  try {
    const initial = await service.handle("workspace.create", {
      name: "sample",
      repositories: ["one"],
    });
    Git.prototype.run = async function (args, check = true) {
      if (
        failure &&
        this.path.endsWith("/three") &&
        args[0] === "worktree" &&
        args[1] === "add"
      )
        throw new WorkbenchError("git_timeout", "injected");
      return original.call(this, args, check);
    };
    const request = {
      workspaceId: "sample",
      repositories: ["two", "three"],
      baseRefs: { two: "HEAD", three: "HEAD" },
    };
    await assert.rejects(service.handle("workspace.addRepositories", request));
    assert.equal(service.workspaces.get("sample").repositories.length, 2);
    await assert.rejects(
      service.handle("workspace.runtime", { workspaceId: "sample" }),
      /recover repository/,
    );
    failure = false;
    assert.equal(
      (await service.handle("workspace.addRepositories", request)).repositories
        .length,
      3,
    );
    assert.equal(
      (await service.handle("workspace.addRepositories", request)).repositories
        .length,
      3,
    );
    assert.equal(service.workspaces.get("sample").createdAt, initial.createdAt);
    writeFileSync(join(initial.treePath, "one/README.md"), "user changes\n");
    writeFileSync(join(initial.treePath, "one/.gitignore"), ".cache/\n");
    mkdirSync(join(initial.treePath, "one/.cache"), { recursive: true });
    writeFileSync(join(initial.treePath, "one/.cache/ignored.bin"), "ignored cache\n");
    writeFileSync(join(initial.treePath, "extra.txt"), "extra workspace content\n");
    const outside = join(f.root, "outside-target");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "outside\n");
    symlinkSync(outside, join(initial.treePath, "outside-link"));
    mkdirSync(f.config.cacheRoot, { recursive: true });
    const externalCache = join(f.config.cacheRoot, "keep.bin");
    writeFileSync(externalCache, "cache stays\n");
    await service.handle("workspace.remove", { workspaceId: "sample" });
    const preview = await service.handle("workspace.delete", { workspaceId: "sample", confirm: false });
    assert.equal(preview.canDelete, true);
    assert.equal(preview.requiresDataLossConfirmation, true);
    assert.ok(preview.dataLossSummary.repositories.some((repo: { repositoryId: string; paths: string[] }) =>
      repo.repositoryId === "one" && repo.paths.some((path) => path.includes(".cache"))));
    assert.ok(preview.dataLossSummary.extraPaths.includes("extra.txt"));
    await assert.rejects(
      service.handle("workspace.delete", {
        workspaceId: "sample",
        confirm: true,
      }),
      /Explicit data-loss confirmation is required/,
    );
    assert.equal(readFileSync(join(initial.treePath, "one/README.md"), "utf8"), "user changes\n");
    const deleted = await service.handle("workspace.delete", { workspaceId: "sample", confirm: true, confirmDataLoss: true });
    assert.equal(deleted.deleted, true);
    assert.equal(existsSync(initial.treePath), false);
    assert.equal(readFileSync(join(outside, "keep.txt"), "utf8"), "outside\n");
    assert.equal(readFileSync(externalCache, "utf8"), "cache stays\n");
  } finally {
    Git.prototype.run = original;
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("Node runtime preparation supports Node and Python project requirements", async () => {
  const f = fixture({
    toolchain: {
      mode: "system",
      runtimePaths: [dirname(process.execPath)],
      repositories: {
        one: { node: process.versions.node.split(".")[0] },
        two: { python: "3.11" },
      },
    },
  });
  const service = new Service(f.config);
  try {
    const created = await service.handle("workspace.create", { name: "sample", repositories: ["one"] });
    const prepared = await prepareRuntime(service, { workspaceId: created.id, repositoryId: "one" });
    assert.equal(prepared.status, "ready");
    const runtime = await service.handle("workspace.runtime", { workspaceId: created.id });
    assert.equal(runtime.toolchain.environment.variables.NPM_CONFIG_CACHE, join(service.runtime!.cacheRoot(created), "npm"));
    assert.equal(service.runtime?.requirements.two.python, "3.11");
    const raw = JSON.parse(readFileSync(f.configPath, "utf8"));
    raw.toolchain.repositories.two = { python: "3.11" };
    writeFileSync(f.configPath, JSON.stringify(raw));
    await service.handle("observer.reload");
    assert.equal(service.runtime?.requirements.two.python, "3.11");
  } finally {
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("cache single-flight, refresh, persistence and bounds", async () => {
  const f = fixture({ limits: { cacheTtlSeconds: 0.5 } }),
    cache = new ObservationCache(f.config);
  let calls = 0;
  try {
    const producer = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      return {
        value: calls,
        observation: { state: "ready", observedAt: new Date().toISOString() },
      };
    };
    const results = await Promise.all(
      Array.from({ length: 10 }, () => cache.read("key", "one", producer)),
    );
    assert.equal(calls, 1);
    assert.ok(results.every((r) => r.value === 1));
    assert.equal(
      (await cache.read("key", "two", producer)).cache.refreshing,
      true,
    );
    const refreshing = await cache.read("key", "two", producer);
    assert.equal(refreshing.observation.state, "ready");
    assert.equal(refreshing.observation.cacheState, "refreshing");
    assert.equal(refreshing.observation.refreshing, true);
    await new Promise((r) => setTimeout(r, 30));
    const fresh = await cache.read("key", "two", producer);
    assert.equal(fresh.value, 2);
    assert.equal(fresh.observation.state, "ready");
    assert.equal(fresh.observation.cacheState, "fresh");
    assert.equal(fresh.observation.refreshing, false);
    await cache.close();
    const reopened = new ObservationCache(f.config);
    assert.equal((await reopened.read("key", "two", producer)).value, 2);
    await reopened.close();
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("cache preserves stale data across transient refresh failures", async () => {
  const f = fixture({ limits: { cacheTtlSeconds: 0.5 } });
  const cache = new ObservationCache(f.config);
  try {
    await cache.read("failed-refresh", "one", async () => ({
      value: "last-good",
      observation: { state: "ready", observedAt: "2026-01-01T00:00:00Z" },
    }));
    await new Promise((r) => setTimeout(r, 550));
    const stale = await cache.read("failed-refresh", "two", async () => {
      throw new WorkbenchError("git_timeout", "injected refresh timeout");
    });
    assert.equal(stale.value, "last-good");
    assert.equal(stale.observation.state, "ready");
    assert.equal(stale.observation.cacheState, "refreshing");
    await new Promise((r) => setTimeout(r, 30));

    const afterFailure = await cache.read("failed-refresh", "two", async () => {
      throw new WorkbenchError("git_timeout", "injected refresh timeout");
    });
    assert.equal(afterFailure.value, "last-good");
    assert.equal(afterFailure.observation.state, "partial");
    assert.ok(afterFailure.observation.issues.some((issue: Json) => issue.code === "git_timeout"));
    await new Promise((r) => setTimeout(r, 30));

    await cache.read("failed-refresh", "three", async () => ({
      value: "recovered",
      observation: { state: "ready", observedAt: "2026-01-02T00:00:00Z" },
    }));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(
      (await cache.read("failed-refresh", "three", async () => {
        throw new Error("unexpected second recovery");
      })).value,
      "recovered",
    );
  } finally {
    await cache.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

// Watchdog only detects a deadlock. Cache/Git ordering is asserted with gates,
// not elapsed-time thresholds that include worker startup and CI scheduling.
async function boundedCacheRead<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("cached read waited for a blocked dependency")), 10000);
    })]);
  } finally { clearTimeout(timer); }
}

test("slow fingerprints do not block cached data and changed fingerprints refresh once", async () => {
  const f = fixture({ limits: { cacheTtlSeconds: 0.5 } });
  const cache = new ObservationCache(f.config, () => 0);
  let refreshes = 0;
  let releaseFingerprint!: (value: string) => void;
  const fingerprint = new Promise<string>(resolve => { releaseFingerprint = resolve; });
  try {
    await cache.read("slow-fingerprint", "old", async () => ({
      value: "last-good",
      observation: { state: "ready", observedAt: "2026-01-01T00:00:00Z" },
    }));
    const published = new Promise<void>(resolve => { cache.onProduced = () => resolve(); });
    const cached = await boundedCacheRead(cache.read(
      "slow-fingerprint", () => fingerprint,
      async () => {
        refreshes++;
        return { value: "new-value", observation: { state: "ready", observedAt: "2026-01-02T00:00:00Z" } };
      },
    ));
    assert.equal(cached.value, "last-good");
    assert.equal(refreshes, 0, "cached content must return before the fingerprint is released");
    releaseFingerprint("new");
    await boundedCacheRead(published);
    assert.equal(refreshes, 1);
    assert.equal((await cache.read("slow-fingerprint", "new", async () => {
      refreshes++;
      throw new Error("unexpected second refresh");
    })).value, "new-value");
    assert.equal(refreshes, 1);
  } finally {
    releaseFingerprint("new");
    await cache.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("persisted workspace detail is shown before a new scheduler registers every repository", async () => {
  const f = fixture();
  let service = new Service(f.config);
  const originalRun = Git.prototype.run;
  let releaseGit!: () => void;
  const gitGate = new Promise<void>(resolve => { releaseGit = resolve; });
  try {
    const first = await service.handle("workspace.detail", { workspaceId: "main" });
    assert.equal(first.observation.state, "ready");
    await service.close();

    service = new Service(f.config);
    Git.prototype.run = async function (args, check = true) {
      await gitGate;
      return originalRun.call(this, args, check);
    };
    // Any implementation awaiting registration now deadlocks until the watchdog
    // fails; machine load cannot turn a correct non-blocking read into a failure.
    const cached = await boundedCacheRead(service.handle("workspace.detail", { workspaceId: "main" }));
    assert.equal(cached.observation.state, "ready");
    assert.equal(cached.repositories.length, first.repositories.length);
  } finally {
    Git.prototype.run = originalRun;
    releaseGit();
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("cache evicts stale data for durable refresh failures", async () => {
  const f = fixture({ limits: { cacheTtlSeconds: 0.5 } });
  const cache = new ObservationCache(f.config);
  try {
    await cache.read("durable-refresh", "one", async () => ({
      value: "old",
      observation: { state: "ready", observedAt: "2026-01-01T00:00:00Z" },
    }));
    await new Promise((r) => setTimeout(r, 550));
    const stale = await cache.read("durable-refresh", "two", async () => {
      throw new WorkbenchError("path_invalid", "injected invalid path");
    });
    assert.equal(stale.value, "old");
    await new Promise((r) => setTimeout(r, 30));
    await assert.rejects(
      cache.read("durable-refresh", "two", async () => {
        throw new WorkbenchError("path_invalid", "invalid path remains invalid");
      }),
      /invalid path remains invalid/,
    );
  } finally {
    await cache.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("observation cache closes new work and releases retained entries", async () => {
  const f = fixture();
  const cache = new ObservationCache(f.config);
  try {
    await cache.read("close-me", "v1", async () => ({ observation: { state: "ready" }, value: "held" }), true, true);
    assert.equal(cache.status().memory.entries, 1);
    await cache.close();
    assert.equal(cache.status().closed, true);
    assert.equal(cache.status().memory.entries, 0);
    await assert.rejects(cache.read("after-close", "v1", async () => ({ observation: { state: "ready" } })), /observation cache is closed/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test("repository graph and changes keep ready state during stale branch refresh", async () => {
  const f = fixture({ limits: { cacheTtlSeconds: 0.5 } });
  const {ObservationScheduler}=await import('../server/backend/observation-scheduler.ts');
  let cacheTime=Date.now();
  // The test controls invalidation explicitly; native watcher timing is covered separately.
  const scheduler=new ObservationScheduler({subscribe:async()=>({unsubscribe:async()=>{}})});
  const service = new Service(f.config,undefined,{scheduler,cacheClock:()=>cacheTime});
  try {
    const workspace = await service.handle("workspace.create", {
      name: "branch-refresh",
      repositories: ["one"],
    });
    const graphParams = {
      workspaceId: workspace.id,
      repositoryId: "one",
      historyMode: "branch",
      maxCommits: 50,
    };
    const changesParams = {
      workspaceId: workspace.id,
      repositoryId: "one",
      scope: "branch",
    };
    // Warm watcher identity first: initialization can invalidate the initial
    // snapshot, but elapsed cache TTL alone must never invalidate it.
    await service.observation.scheduler.register(workspace.id, workspace.repositories[0].worktreePath);
    const graph = await service.handle("repository.graph", graphParams);
    const changes = await service.handle("repository.changes", changesParams);
    assert.equal(graph.observation.state, "ready");
    assert.equal(changes.observation.state, "ready");
    cacheTime+=550;

    // TTL is not invalidation. Explicitly invalidate the same cached snapshots.
    assert.equal((await service.handle("repository.graph", graphParams)).cache.refreshing, false);
    service.observation.scheduler.force(workspace.id);
    const staleGraph = await service.handle("repository.graph", graphParams);
    const staleChanges = await service.handle("repository.changes", changesParams);
    assert.equal(staleGraph.observation.state, "ready");
    assert.equal(staleGraph.observation.cacheState, "refreshing");
    assert.equal(staleGraph.cache.refreshing, true);
    assert.equal(staleChanges.observation.state, "ready");
    assert.equal(staleChanges.observation.cacheState, "refreshing");
    assert.equal(staleChanges.cache.refreshing, true);

    const deadline=Date.now()+5000;
    while(service.cache.status().refreshing && Date.now()<deadline)await new Promise(resolve=>setImmediate(resolve));
    assert.equal(service.cache.status().refreshing,0,'background producers did not complete');
    assert.equal((await service.handle("repository.graph", graphParams)).observation.state, "ready");
    assert.equal((await service.handle("repository.changes", changesParams)).observation.state, "ready");
  } finally {
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("activity and path traversal fail closed while branch-backed commits survive permanent deletion", async () => {
  const f = fixture(),
    service = new Service(f.config);
  try {
    const w = await service.handle("workspace.create", {
      name: "sample",
      repositories: ["one"],
    });
    writeFileSync(
      join(f.config.stateRoot, "agent-bindings.json"),
      JSON.stringify({
        bindings: [{ workspaceId: "sample", status: "running" }],
      }),
    );
    writeFileSync(
      join(f.config.stateRoot, "agent-bindings.json"),
      JSON.stringify({ bindings: [] }),
    );
    await service.handle("workspace.addRepositories", {workspaceId:"sample",repositories:["two"]});
    await assert.rejects(
      service.handle("repository.diff", {
        workspaceId: "sample",
        repositoryId: "one",
        scope: "working",
        path: "../secret",
      }),
    );
    await service.handle("workspace.addRepositories", { workspaceId: "sample", repositories: ["two"] });
    const committedHeads: Record<string, string> = {};
    const preservedBranches: Record<string, string> = {};
    for (const repositoryId of ["one", "two"]) {
      writeFileSync(join(w.treePath, repositoryId, "README.md"), "committed\n");
      git(join(w.treePath, repositoryId), ["add", "."]);
      git(join(w.treePath, repositoryId), ["commit", "-qm", "user commit"]);
      committedHeads[repositoryId] = git(join(w.treePath, repositoryId), ["rev-parse", "HEAD"]);
      preservedBranches[repositoryId] = git(join(w.treePath, repositoryId), ["branch", "--show-current"]);
    }
    await service.handle("workspace.remove", { workspaceId: "sample" });
    const preview = await service.handle("workspace.delete", { workspaceId: "sample", confirm: false });
    assert.equal(preview.canDelete, true);
    assert.deepEqual(preview.branchesPreserved, Object.values(preservedBranches));
    const deleted = await service.handle("workspace.delete", { workspaceId: "sample", confirm: true });
    assert.equal(deleted.deleted, true);
    for (const repositoryId of ["one", "two"]) {
      const source = join(f.root, repositoryId);
      assert.equal(git(source, ["rev-parse", `refs/heads/${preservedBranches[repositoryId]}`]), committedHeads[repositoryId]);
      assert.equal(git(source, ["cat-file", "-e", `${committedHeads[repositoryId]}^{commit}`]), "");
    }
  } finally {
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("permanent deletion warns on registered branch drift and preserves both branches", async () => {
  const f = fixture(), service = new Service(f.config);
  try {
    const workspace = await service.handle("workspace.create", { name: "branch-drift", repositories: ["one"] });
    const repo = workspace.repositories[0];
    const currentBranch = "release/branch-drift";
    git(repo.sourcePath, ["branch", currentBranch]);
    git(repo.worktreePath, ["checkout", "-q", currentBranch]);
    writeFileSync(join(repo.worktreePath, "uncommitted.txt"), "discard only after confirmation\n");
    await service.handle("workspace.remove", { workspaceId: workspace.id });

    const preview = await service.handle("workspace.delete", { workspaceId: workspace.id, confirm: false });
    assert.equal(preview.canDelete, true);
    assert.equal(preview.requiresDataLossConfirmation, true);
    assert.deepEqual(preview.gitIdentityWarnings, [{
      repositoryId: repo.id,
      code: "worktree_branch_changed",
      recordedBranch: repo.branch,
      currentBranch,
    }]);
    await assert.rejects(service.handle("workspace.delete", { workspaceId: workspace.id, confirm: true }), /Explicit data-loss confirmation is required/);
    const deleted = await service.handle("workspace.delete", { workspaceId: workspace.id, confirm: true, confirmDataLoss: true });
    assert.equal(deleted.deleted, true);
    assert.ok(deleted.branchesPreserved.includes(repo.branch));
    assert.ok(deleted.branchesPreserved.includes(currentBranch));
    assert.equal(existsSync(workspace.treePath), false);
    assert.notEqual(git(repo.sourcePath, ["show-ref", "--verify", "--hash", `refs/heads/${currentBranch}`]), "");
    assert.notEqual(git(repo.sourcePath, ["show-ref", "--verify", "--hash", `refs/heads/${repo.branch}`]), "");
  } finally {
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("permanent deletion falls back to the managed tree when Git identity is unavailable", async () => {
  const f = fixture(), service = new Service(f.config);
  try {
    const workspace = await service.handle("workspace.create", { name: "unregistered-tree", repositories: ["one"] });
    const repo = workspace.repositories[0];
    const commit = git(repo.sourcePath, ["rev-parse", `refs/heads/${repo.branch}`]);
    await service.handle("workspace.remove", { workspaceId: workspace.id });
    git(repo.sourcePath, ["worktree", "remove", repo.worktreePath]);
    mkdirSync(repo.worktreePath, { recursive: true });
    writeFileSync(join(repo.worktreePath, "created-without-worktree-metadata.txt"), "inside Workspace boundary\n");

    const preview = await service.handle("workspace.delete", { workspaceId: workspace.id, confirm: false });
    assert.equal(preview.canDelete, true);
    assert.equal(preview.requiresDataLossConfirmation, true);
    assert.deepEqual(preview.gitIdentityWarnings, [{ repositoryId: repo.id, code: "worktree_cleanup_skipped" }]);
    await assert.rejects(
      service.handle("workspace.delete", { workspaceId: workspace.id, confirm: true }),
      /Explicit data-loss confirmation is required/,
    );
    const deleted = await service.handle("workspace.delete", { workspaceId: workspace.id, confirm: true, confirmDataLoss: true });
    assert.equal(deleted.deleted, true);
    assert.equal(existsSync(workspace.treePath), false);
    assert.equal(existsSync(service.workspaces.records.recordPath(workspace.id)), false);
    assert.equal(git(repo.sourcePath, ["show-ref", "--verify", "--hash", `refs/heads/${repo.branch}`]), commit);
  } finally {
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("partial permanent deletion retains the record and can be retried", async () => {
  const f = fixture(), service = new Service(f.config), original = Git.prototype.run;
  let failSecondRepository = true;
  try {
    const workspace = await service.handle("workspace.create", { name: "partial-delete", repositories: ["one", "two"] });
    writeFileSync(join(workspace.treePath, "one/README.md"), "dirty\n");
    await service.handle("workspace.remove", { workspaceId: workspace.id });
    Git.prototype.run = async function (args, check = true) {
      if (failSecondRepository && this.path.endsWith("/two") && args[0] === "worktree" && args[1] === "remove")
        throw new WorkbenchError("injected_delete_failure", "injected second repository failure");
      return original.call(this, args, check);
    };
    await assert.rejects(service.handle("workspace.delete", { workspaceId: workspace.id, confirm: true, confirmDataLoss: true }), /injected second repository failure/);
    assert.equal(existsSync(service.workspaces.records.recordPath(workspace.id)), true);
    assert.equal(existsSync(workspace.repositories.find((repo: { id: string }) => repo.id === "one").worktreePath), false);
    assert.equal(existsSync(workspace.repositories.find((repo: { id: string }) => repo.id === "two").worktreePath), true);
    assert.equal(service.workspaces.get(workspace.id).permanentDeletion.status, "in_progress");
    assert.throws(() => service.workspaces.restore({ workspaceId: workspace.id }), /must be retried before restoring/);
    failSecondRepository = false;
    const deleted = await service.handle("workspace.delete", { workspaceId: workspace.id, confirm: true, confirmDataLoss: true });
    assert.equal(deleted.deleted, true);
    assert.equal(existsSync(service.workspaces.records.recordPath(workspace.id)), false);
    assert.equal(existsSync(workspace.treePath), false);
  } finally {
    Git.prototype.run = original;
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("permanent deletion never removes a configured cache root inside the managed tree", async () => {
  const f = fixture(), service = new Service(f.config);
  try {
    const workspace = await service.handle("workspace.create", { name: "cache-boundary", repositories: ["one"] });
    const cacheRoot = join(workspace.treePath, "one", ".cache");
    mkdirSync(cacheRoot, { recursive: true });
    writeFileSync(join(cacheRoot, "keep.bin"), "cache\n");
    service.workspaces.config.cacheRoot = cacheRoot;
    await service.handle("workspace.remove", { workspaceId: workspace.id });
    const preview = await service.handle("workspace.delete", { workspaceId: workspace.id, confirm: false });
    assert.equal(preview.canDelete, false);
    assert.equal(preview.blockedReason, "workspace_cache_overlap");
    assert.equal(readFileSync(join(cacheRoot, "keep.bin"), "utf8"), "cache\n");
    assert.equal(existsSync(workspace.treePath), true);
  } finally {
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("permanent deletion removes read-only nested module-cache directories inside the managed tree", async () => {
  const f = fixture(), service = new Service(f.config);
  let readOnlyModuleDir = "";
  try {
    const workspace = await service.handle("workspace.create", { name: "readonly-module-cache", repositories: ["one"] });
    readOnlyModuleDir = join(workspace.treePath, "build/server-go-mod-cache/go1.26.8/cloud.google.com/go/compute/metadata@v0.9.0");
    mkdirSync(readOnlyModuleDir, { recursive: true });
    const changes = join(readOnlyModuleDir, "CHANGES.md");
    writeFileSync(changes, "read-only module cache entry\n");
    chmodSync(changes, 0o444);
    chmodSync(readOnlyModuleDir, 0o555);
    await service.handle("workspace.remove", { workspaceId: workspace.id });
    const preview = await service.handle("workspace.delete", { workspaceId: workspace.id, confirm: false });
    assert.equal(preview.canDelete, true);
    assert.equal(preview.requiresDataLossConfirmation, true);
    await assert.rejects(service.handle("workspace.delete", { workspaceId: workspace.id, confirm: true }), /Explicit data-loss confirmation is required/);
    assert.equal(existsSync(changes), true);
    const deleted = await service.handle("workspace.delete", { workspaceId: workspace.id, confirm: true, confirmDataLoss: true });
    assert.equal(deleted.deleted, true);
    assert.equal(existsSync(workspace.treePath), false);
    assert.equal(existsSync(changes), false);
  } finally {
    try { if (readOnlyModuleDir && existsSync(readOnlyModuleDir)) chmodSync(readOnlyModuleDir, 0o755); } catch { /* Preserve the original failure. */ }
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("native create reconciles Git completion followed by timeout", async () => {
  const f = fixture(),
    service = new Service(f.config),
    original = Git.prototype.run;
  try {
    Git.prototype.run = async function (args, check = true) {
      const result = await original.call(this, args, check);
      if (args[0] === "worktree" && args[1] === "add")
        throw new WorkbenchError("git_timeout", "injected after completion");
      return result;
    };
    const w = await service.handle("workspace.create", {
      name: "timeout",
      repositories: ["one"],
    });
    assert.equal(w.state, "active");
    assert.equal(
      (await service.handle("workspace.runtime", { workspaceId: w.id }))
        .repositories.length,
      1,
    );
  } finally {
    Git.prototype.run = original;
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("root, rename and symlink diffs preserve selected-path boundaries", async () => {
  const f = fixture(),
    service = new Service(f.config);
  try {
    const w = await service.handle("workspace.create", {
        name: "paths",
        repositories: ["one"],
      }),
      path = w.repositories[0].worktreePath;
    const initial = git(path, ["rev-parse", "HEAD"]);
    // This regression checks Git comparison semantics. Establish the real
    // metadata worker before entering the bounded foreground read; worker
    // startup and control deadlines have their own lifecycle tests.
    await service.workspaces.observationRecords.request("context", {
      workspaceId: w.id, repository: "one",
    });
    assert.match(
      (
        await service.handle("repository.diff", {
          workspaceId: w.id,
          repositoryId: "one",
          scope: "commit",
          commitSha: initial,
          path: "README.md",
        })
      ).patch,
      /initial/,
    );
    renameSync(join(path, "README.md"), join(path, "renamed.md"));
    git(path, ["add", "."]);
    git(path, ["commit", "-qm", "rename"]);
    const commit = git(path, ["rev-parse", "HEAD"]),
      params = {
        workspaceId: w.id,
        repositoryId: "one",
        scope: "commit",
        commitSha: commit,
      };
    const files = (await service.handle("repository.changes", params)).files;
    assert.equal(files[0].oldPath, "README.md");
    assert.equal(files[0].path, "renamed.md");
    assert.match(
      (
        await service.handle("repository.diff", {
          ...params,
          path: "renamed.md",
        })
      ).patch,
      /rename from README.md/,
    );
    const secret = join(f.root, "secret");
    writeFileSync(secret, "outside-secret");
    symlinkSync(secret, join(path, "external"));
    const linked = await service.handle("repository.diff", {
      workspaceId: w.id, repositoryId: "one", scope: "working", path: "external",
    });
    assert.match(linked.patch, /new file mode 120000/);
    assert.doesNotMatch(linked.patch, /outside-secret/);

  } finally {
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("local Node CLI execution validates prepared runtimes and init preserves existing config", async () => {
  const f = fixture({
      toolchain: {
        mode: "system",
        runtimePaths: [dirname(process.execPath)],
        repositories: { one: { node: process.versions.node.split(".")[0] } },
      },
    }),
    service = new Service(f.config);
  try {
    const before = readFileSync(f.configPath, "utf8");
    const init = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        resolve(import.meta.dirname, "../server/backend/main.ts"),
        "init",
        "--root",
        f.root,
        "--output",
        f.configPath,
      ],
      { encoding: "utf8" },
    );
    assert.equal(init.status, 1);
    assert.equal(readFileSync(f.configPath, "utf8"), before);
    await service.handle("workspace.create", {
      name: "local",
      repositories: ["one"],
    });
    assert.equal(await executeLocal(service, "local", "one", [process.execPath, "--version"]),0);
    await prepareRuntime(service, {
      workspaceId: "local",
      repositoryId: "one",
    });
    assert.equal(
      await executeLocal(service, "local", "one", [
        process.execPath,
        "-e",
        `process.exit(process.env.NPM_CONFIG_CACHE===${JSON.stringify(join(service.runtime!.cacheRoot(service.workspaces.get("local")), "npm"))}&&process.env.GOTOOLCHAIN==='local'?0:1)`,
      ]),
      0,
    );
    service.runtime!.requirements.one.node = "999";
    await assert.rejects(
      executeLocal(service, "local", "one", [process.execPath, "--version"]),
      /prepar/,
    );
  } finally {
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("mise data is shared while caches are isolated by workspace", async () => {
  const f = fixture({ toolchain: { mode: "auto", manager: "mise", repositories: { one: { go: "1.26" } } } });
  const service = new Service(f.config);
  try {
    const first = await service.handle("workspace.create", { name: "first", repositories: ["one"] });
    const second = await service.handle("workspace.create", { name: "second", repositories: ["one"] });
    const a = service.runtime!.cache(first, ["go", "python", "node"], true);
    const b = service.runtime!.cache(second, ["go", "python", "node"], true);
    assert.equal(a.MISE_DATA_DIR, join(f.config.stateRoot, "toolchains", "mise"));
    assert.equal(a.MISE_DATA_DIR, b.MISE_DATA_DIR);
    for (const name of ["MISE_CACHE_DIR", "GOCACHE", "GOMODCACHE", "PIP_CACHE_DIR", "NPM_CONFIG_CACHE"]) {
      assert.ok(a[name].startsWith(service.runtime!.cacheRoot(first)));
      assert.ok(b[name].startsWith(service.runtime!.cacheRoot(second)));
      assert.notEqual(a[name], b[name]);
    }
    assert.equal(service.runtime!.summary(first).cache.scope, "workspace");
    assert.equal(service.runtime!.summary(first).environment.variables.MISE_DATA_DIR, a.MISE_DATA_DIR);
    assert.equal(service.runtime!.summary(first).environment.variables.MISE_CACHE_DIR, a.MISE_CACHE_DIR);
    assert.equal(git(join(f.root, "one"), ["status", "--porcelain"]), "");
    const blocked = join(f.root, "blocked-cache");
    writeFileSync(blocked, "not a directory");
    service.runtime!.config.cacheRoot = blocked;
    assert.throws(() => service.runtime!.cache(first, ["go"], true), (error: any) => error?.code === "runtime_cache_unavailable");
  } finally {
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("repository IDs matching JavaScript prototype names retain journals and runtime requirements", async () => {
  const f = fixture({
      repositories: [
        { id: "one", path: "one" },
        { id: "__proto__", path: "two" },
      ],
      toolchain: {
        mode: "system",
        repositories: JSON.parse('{"__proto__":{"node":"999"}}'),
      },
    }),
    service = new Service(f.config);
  try {
    await service.handle("workspace.create", {
      name: "keys",
      repositories: ["one"],
    });
    const result = await service.handle("workspace.addRepositories", {
      workspaceId: "keys",
      repositories: ["__proto__"],
    });
    assert.equal(result.repositories.length, 2);
    let preparation = await service.handle("workspace.prepare.task", {
      action: "status", operationId: result.preparationOperationId,
    });
    const deadline = Date.now() + 30_000;
    while (["queued", "running"].includes(preparation.state) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
      preparation = await service.handle("workspace.prepare.task", {
        action: "status", operationId: result.preparationOperationId,
      });
    }
    assert.equal(preparation.repositories[0].result?.status, "prepare_failed");
    const identity = await service.handle("workspace.runtime", {workspaceId:"keys"});
    assert.equal(identity.toolchain.preparedRepositories["__proto__"].status,"prepare_failed");
    const saved = service.workspaces.get("keys");
    assert.equal(saved.repositories[1].id, "__proto__");
    assert.equal(Object.keys(saved.repositoryAdditions).length, 0);
  } finally {
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("workspace detail returns completed repositories when one Git observation times out", async () => {
  const f = fixture(),
    service = new Service(f.config),
    original = Git.prototype.run;
  try {
    await service.handle("workspace.create", {
      name: "partial-detail",
      repositories: ["one", "two", "three"],
    });
    Git.prototype.run = async function (args, check = true) {
      if (args[0] === "status" && this.path.endsWith("/one"))
        throw new WorkbenchError("observation_timeout", "injected observation timeout");
      return original.call(this, args, check);
    };
    const detail = await service.handle("workspace.detail", {
      workspaceId: "partial-detail",
    });
    assert.equal(detail.observation.state, "partial");
    assert.ok(detail.repositories.find((repo: Json) => String(repo.repoPath).endsWith("two"))?.head);
    assert.equal(
      detail.repositories.find((repo: Json) => String(repo.repoPath).endsWith("one"))?.issues[0]?.code,
      "observation_timeout",
    );
  } finally {
    Git.prototype.run = original;
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("partial observations retain successful rows without an endless refresh loop", async () => {
  const f = fixture(),
    cache = new ObservationCache(f.config);
  try {
    await cache.read("partial", "one", async () => ({
      repositories: [{ repoPath: "one", head: "known-good", issues: [] }],
      observation: { state: "ready", observedAt: "2026-01-01T00:00:00Z" },
    }));
    await cache.read("partial", "two", async () => ({
      repositories: [
        { repoPath: "one", head: null, issues: [{ code: "git_timeout" }] },
      ],
      observation: { state: "partial", observedAt: "2026-01-02T00:00:00Z" },
    }));
    await new Promise((r) => setTimeout(r, 10));
    const completed = await cache.read("partial", "two", async () => {
      throw new Error("unexpected refresh");
    });
    assert.equal(completed.cache.refreshing, false);
    assert.equal(completed.observation.state, "partial");
    assert.equal(
      completed.observation.lastSuccessfulAt,
      "2026-01-01T00:00:00Z",
    );
    assert.equal(completed.repositories[0].head, "known-good");
    assert.equal(completed.repositories[0].observationStale, true);
  } finally {
    await cache.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("repository symlink changes cannot escape the configured source root", async () => {
  const f = fixture(),
    outside = realpathSync(mkdtempSync("/tmp/wb-outside-")),
    service = new Service(f.config);
  try {
    await service.handle("workspace.create", {
      name: "boundary",
      repositories: ["one"],
    });
    renameSync(join(f.root, "two"), join(f.root, "saved-two"));
    symlinkSync(outside, join(f.root, "two"));
    await assert.rejects(
      service.handle("workspace.addRepositories", {
        workspaceId: "boundary",
        repositories: ["two"],
      }),
      (error: unknown) =>
        error instanceof WorkbenchError && error.code === "path_outside_root",
    );
    assert.equal(service.workspaces.get("boundary").repositories.length, 1);
  } finally {
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("repository additions honor configured default base when the request omits a ref", async () => {
  const f = fixture({
      repositories: [
        { id: "one", path: "one" },
        { id: "two", path: "two", defaultBase: "base" },
      ],
    }),
    service = new Service(f.config);
  try {
    const source = join(f.root, "two");
    git(source, ["branch", "base"]);
    const expected = git(source, ["rev-parse", "base"]);
    writeFileSync(join(source, "README.md"), "later commit\n");
    git(source, ["add", "."]);
    git(source, ["commit", "-qm", "later"]);
    await service.handle("workspace.create", {
      name: "base",
      repositories: ["one"],
    });
    const added = await service.handle("workspace.addRepositories", {
      workspaceId: "base",
      repositories: ["two"],
    });
    assert.equal(added.repositories[1].baseRef, "base");
    assert.equal(added.repositories[1].baseSha, expected);
  } finally {
    await service.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('partial versioned observations can recover without a new filesystem event', async () => {
  const f = fixture({ limits: { cacheTtlSeconds: 0.5 } }), cache = new ObservationCache(f.config);
  try {
    await cache.read('partial-recovery', 'same-token', async () => ({ value: 'old', observation: { state: 'partial', issues: [{ code: 'git_timeout' }] } }), true);
    await new Promise(resolve => setTimeout(resolve, 550));
    let produced!: () => void;
    const ready = new Promise<void>(resolve => { produced = resolve; });
    const retained = await cache.read('partial-recovery', 'same-token', async () => {
      produced(); return { value: 'recovered', observation: { state: 'ready' } };
    }, true);
    assert.equal(retained.value, 'old');
    await ready;
    await new Promise(resolve => setImmediate(resolve));
    const recovered = await cache.read('partial-recovery', 'same-token', async () => { throw Error('unexpected reread'); }, true);
    assert.equal(recovered.value, 'recovered');
    assert.equal(recovered.observation.state, 'ready');
  } finally { await cache.close(); rmSync(f.root, { recursive: true, force: true }); }
});

test('title lookup validates linked instances, new creators and requirement sources without reconciling a partial project',async()=>{
  const f=fixture(), service=new Service(f.config);
  try{
    const save=(id:string,extra:Json={})=>writeFileSync(join(f.config.recordsRoot,id+'.json'),JSON.stringify({
      schemaVersion:1,id,instanceId:'one',treePath:join(f.config.treesRoot,id),repositories:[],state:'active',...extra
    }));
    save('other');save('manual');save('bound');save('source');save('reused',{instanceId:'two'});
    save('carrier',{creator:{agentId:'owner',recordedAt:'2026-01-01'},usage:{version:1,purpose:'test-integration',requirements:[
      {id:'source',instanceKey:'source:one',displayName:'source'},{id:'reused',instanceKey:'reused:one',displayName:'old'}
    ]}});
    const scope={agentIds:['owner'],workspaceIds:['bound'],instanceKeys:['manual:one','reused:one']};
    const read=async()=> (await service.handle('workspace.list',{titleAssociations:scope})).workspaces;
    const before=gitDiagnostics().commands;
    const rows=await read();
    assert.deepEqual(rows.map((r:Json)=>r.id).sort(),['bound','carrier','manual','source']);
    assert.ok(rows.every((r:Json)=>r.repositories===undefined&&r.treePath===undefined));
    save('manual',{instanceId:'new'});
    save('new',{creator:{agentId:'owner',recordedAt:'2026-01-02'}});
    assert.deepEqual((await read()).map((r:Json)=>r.id).sort(),['bound','carrier','new','source']);
    assert.equal(gitDiagnostics().commands,before);
    assert.ok((await service.handle('workspace.list',{})).workspaces.some((r:Json)=>r.id==='other'));
  }finally{await service.close();rmSync(f.root,{recursive:true,force:true});}
});

test('retired title evidence uses the protected cleanup head and production ref, never a new branch tip or source files',async()=>{
  const f=fixture(), service=new Service(f.config);
  try {
    const created=await service.handle('workspace.create',{name:'retained-source',repositories:['one']});
    const id=created.id, checkout=join(created.treePath,'one'),source=join(f.root,'one');
    const baseSha=git(checkout,['rev-parse','HEAD']);
    git(checkout,['branch','production']);
    writeFileSync(join(checkout,'README.md'),'linked change\n');
    git(checkout,['commit','-am','improve collection']);
    const head=git(checkout,['rev-parse','HEAD']);
    const instance=(await service.handle('workspace.list',{})).workspaces.find((w:Json)=>w.id===id).instanceKey;
    const retained={id,instance,repositories:[{repositoryId:'one',baseSha,head}]};
    const facts=async()=> (await service.handle('organizer.versions',{workspaceIds:[id],productionBranches:{one:'production'},factsOnly:true,demand:true,retained:[retained]})).facts[id];
    const read=()=>service.handle('organizer.materials',{workspaceId:id,instance,retained,productionBranches:{one:'production'}});
    assert.equal((await facts()).ready,false);
    await service.handle('workspace.remove',{workspaceId:id});
    await service.handle('workspace.cleanup',{workspaceId:id,confirm:true});
    assert.equal(existsSync(checkout),false);
    const path=join(f.config.recordsRoot,id+'.json'),record=JSON.parse(readFileSync(path,'utf8'));
    assert.equal(record.repositories[0].retainedHead,head);
    assert.deepEqual((await service.handle('workspace.list',{titleAssociations:{instanceKeys:[instance]}})).workspaces.map((w:Json)=>[w.instanceKey,w.state]),[[instance,'removed']]);
    assert.equal((await service.handle('workspace.list',{titleAssociations:{workspaceIds:[id]}})).workspaces.length,0);
    const stale=await facts();
    assert.equal(stale.repositories[0].head,head);
    assert.equal((await read()).state,'pending');
    git(source,['update-ref','refs/heads/production',head]);
    git(source,['update-ref','refs/heads/'+record.repositories[0].branch,baseSha]);
    writeFileSync(join(source,'README.md'),'unrelated draft\n');
    const current=await facts();
    assert.notEqual(stale.productionKey,current.productionKey);
    assert.equal(stale.commitKey,current.commitKey);
    const result=await read();
    assert.equal(result.state,'deployed');
    assert.equal(result.repositories[0].dirty,false);
    assert.equal(result.repositories[0].head,head);
    assert.ok(!JSON.stringify(result).includes('unrelated draft'));
    const checkoutRelative=await service.handle('organizer.materials',{workspaceId:id,instance,retained,productionBranches:{one:'HEAD'}});
    assert.equal(checkoutRelative.repositories[0].productionSha,undefined);
    assert.equal(checkoutRelative.repositories[0].referenceUnavailable,true);
    assert.equal(checkoutRelative.repositories[0].head,head);
    delete record.repositories[0].retainedHead;
    writeFileSync(path,JSON.stringify(record));
    assert.equal((await facts()).snapshotOnly,true);
    await assert.rejects(read(),/organizer_source_changed/);
    git(source,['update-ref','refs/heads/'+record.repositories[0].branch,head]);
    assert.equal((await read()).state,'deployed');
    record.instanceId='new-owner';
    writeFileSync(path,JSON.stringify(record));
    assert.equal((await facts()).ready,false);
    await assert.rejects(read(),/workspace_instance_changed/);
  }finally{await service.close();rmSync(f.root,{recursive:true,force:true});}
});

test('missing history is distinguished from replaced, pending and invalid records with no Git commands',async()=>{
  const f=fixture(),service=new Service(f.config);
  try{
    const path=join(f.config.recordsRoot,'former.json'),historyIds=['former'];
    const roster=()=>service.handle('workspace.list',{titleAssociations:{instanceKeys:['former:original'],historyIds}});
    const facts=async()=> (await service.handle('organizer.versions',{workspaceIds:historyIds,retained:[{
      id:'former',instance:'former:original',historyOnly:true,
    }],factsOnly:true,demand:true})).facts.former;
    const before=gitDiagnostics().commands;
    assert.deepEqual((await roster()).missingHistoryIds,historyIds);
    assert.equal((await facts()).snapshotOnly,true);
    writeFileSync(path,'invalid');
    assert.deepEqual((await roster()).missingHistoryIds,[]);
    assert.equal((await facts()).ready,false);
    for(const state of ['deletion_pending','active']){
      writeFileSync(path,JSON.stringify({schemaVersion:1,id:'former',instanceId:'replacement',
        treePath:join(f.config.treesRoot,'former'),repositories:[],state}));
      assert.deepEqual((await roster()).missingHistoryIds,[]);
      assert.equal((await facts()).ready,false);
    }
    assert.equal(gitDiagnostics().commands,before);
  }finally{await service.close();rmSync(f.root,{recursive:true,force:true});}
});
