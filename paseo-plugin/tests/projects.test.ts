import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registeredProjects, resolveProject, type ProjectRoute } from "../server/projects.ts";

test("routing refuses unknown projects and ambiguous global access", () => {
  const sourceRoot = realpathSync(tmpdir());
  const route: ProjectRoute = { configPath: sourceRoot + "/project.json", sourceRoot, workspaceRoot: sourceRoot + "/workspaces", treesRoot: sourceRoot + "/workspaces/trees", recordsRoot: sourceRoot + "/state/records", stateRoot: sourceRoot + "/state", socketPath: sourceRoot + "/socket", displayName: "Fixture" };
  const other = { ...route, configPath: sourceRoot + "/other.json", sourceRoot: sourceRoot + "/other" };
  assert.equal(resolveProject({ directory: sourceRoot }, [route, other]).configPath, route.configPath);
  assert.throws(() => resolveProject({}, [route, other]), /selection_required/);
  assert.throws(() => resolveProject({ projectConfig: "/unknown.json" }, [route]), /not_registered/);
  assert.equal(resolveProject({ projectConfig: other.configPath }, [route, other]).configPath, other.configPath);
});

test("managed Workbench paths resolve their registered project without a copied config", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workspace-workbench-managed-path-")));
  try {
    const route: ProjectRoute = { configPath: join(root, "project.json"), sourceRoot: root, workspaceRoot: join(root, ".workspace-workbench"), treesRoot: join(root, ".workspace-workbench", "worktrees"), recordsRoot: join(root, ".workspace-workbench", "records"), stateRoot: join(root, ".workspace-workbench", "state"), socketPath: join(root, ".workspace-workbench", "observer.sock"), displayName: "Fixture" };
    const managedPath = join(route.treesRoot, "fixture-agent-flow");
    mkdirSync(managedPath, { recursive: true });
    assert.equal(resolveProject({ directory: managedPath }, [route]).configPath, route.configPath);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("project-local configuration is discovered from the current directory without manual registration", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workspace-workbench-project-")));
  try {
    const configDirectory = join(root, ".workspace-workbench");
    mkdirSync(configDirectory, { recursive: true });
    const configPath = join(configDirectory, "project.json");
    writeFileSync(configPath, JSON.stringify({
      schemaVersion: 1,
      project: { id: "fixture", displayName: "Fixture" },
      sourceRoot: "..",
      workspaceRoot: "workspaces",
      stateRoot: "state",
      socketPath: "auto",
      repositories: [],
    }));
    assert.ok(registeredProjects({ directory: root }).some((project) => project.configPath === realpathSync(configPath)));
    assert.equal(resolveProject({ projectConfig: configPath }, []).configPath, realpathSync(configPath));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an explicit project reads only its own configuration and observes alias changes and removal immediately', async (ctx) => {
  const { symlinkSync, unlinkSync } = await import('node:fs');
  const { withIo } = await import('../server/io/context.ts');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wb-routes-')));
  const registry = join(root, 'registry.json');
  const oldRegistry = process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;
  const oldOverride = process.env.WORKSPACE_WORKBENCH_CONFIG;
  process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY = registry;
  delete process.env.WORKSPACE_WORKBENCH_CONFIG;
  ctx.after(() => {
    if (oldRegistry === undefined) delete process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;
    else process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY = oldRegistry;
    if (oldOverride !== undefined) process.env.WORKSPACE_WORKBENCH_CONFIG = oldOverride;
    rmSync(root, { recursive: true, force: true });
  });
  const projects = Array.from({ length: 25 }, (_, i) => {
    const dir = join(root, String(i));
    mkdirSync(dir);
    const path = join(dir, 'custom.json');
    writeFileSync(path, JSON.stringify({ project: { id: 'id-' + i }, sourceRoot: '.', socketPath: 'auto' }));
    return path;
  });
  const target = projects.at(-1)!;
  writeFileSync(registry, JSON.stringify({ configs: projects }));
  const calls: string[] = [];
  const route = withIo({ record: e => calls.push(e.operation) }, { source: 'sessions' }, () =>
    resolveProject({ projectConfig: target }));
  assert.equal(route.displayName, 'id-24');
  assert.equal(calls.filter(c => c === 'readFile').length, 2, 'registry and selected config only');
  assert.ok(calls.filter(c => c === 'realpath').length <= 6);
  assert.deepEqual(registeredProjects().at(-1), route);
  writeFileSync(target, JSON.stringify({ project: { id: 'renamed' }, sourceRoot: '.', socketPath: 'auto' }));
  assert.equal(resolveProject({ projectConfig: target }).displayName, 'renamed');
  const alias = join(root, 'alias');
  symlinkSync(target, alias);
  writeFileSync(registry, JSON.stringify({ configs: [alias, alias] }));
  assert.equal(registeredProjects().length, 1);
  assert.equal(resolveProject({ projectConfig: target }).configPath, target);
  unlinkSync(alias);
  symlinkSync(projects[1], alias);
  assert.throws(() => resolveProject({ projectConfig: target }), /not_registered/);
  assert.equal(resolveProject({ projectConfig: alias }).configPath, projects[1]);
  writeFileSync(registry, JSON.stringify({ configs: [] }));
  assert.throws(() => resolveProject({ projectConfig: alias }), /not_registered/);
  process.env.WORKSPACE_WORKBENCH_CONFIG = target;
  assert.equal(resolveProject({ projectConfig: target }).displayName, 'renamed');
  writeFileSync(target, 'invalid');
  assert.throws(() => resolveProject({ projectConfig: target }), /not_registered/);
});
