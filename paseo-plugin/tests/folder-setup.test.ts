import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { closeBackends } from "../server/backend-manager.ts";
import { saveProjectSetup, scanProject } from "../server/setup.ts";
import {handleObserver} from "../server/observer.ts";
function git(root: string, ...args: string[]): void {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}


test("a folder works without a Git executable and a retry never erases registered repositories", async t => {
  const home = realpathSync(mkdtempSync("/tmp/ww-folder-"));
  const folder = join(home, "folder");
  mkdirSync(folder);
  writeFileSync(join(folder, ".gitignore"), "keep/\n");
  const before = { WORKSPACE_WORKBENCH_PLUGIN_ROOT: process.env.WORKSPACE_WORKBENCH_PLUGIN_ROOT, HOME: process.env.HOME, PATH: process.env.PATH,
    WORKSPACE_WORKBENCH_PROJECT_REGISTRY: process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY,
    WORKSPACE_WORKBENCH_DISABLE_DOWNLOAD: process.env.WORKSPACE_WORKBENCH_DISABLE_DOWNLOAD };
  t.after(async () => {
    await closeBackends();
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(home, {recursive: true, force: true});
  });
  process.env.HOME = home;
  process.env.WORKSPACE_WORKBENCH_PLUGIN_ROOT = join(import.meta.dirname, "..");
  process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY = join(home, "projects.json");
  process.env.WORKSPACE_WORKBENCH_DISABLE_DOWNLOAD = "1";
  process.env.PATH = join(home,"no-git");
  const scan = await scanProject(folder);
  assert.equal(scan.gitAvailable, false);
  assert.deepEqual(scan.repositories, []);
  const input = {directory:folder, repositories:[], shareConfig:false};
  const saved = await saveProjectSetup(input);
  assert.equal(saved.backend.state, "ready", JSON.stringify(saved.backend));
  assert.deepEqual(JSON.parse(readFileSync(saved.project.configPath,"utf8")).repositories, []);
  assert.equal(existsSync(join(folder,".git")), false);
  assert.equal(readFileSync(join(folder,".gitignore"),"utf8"), "keep/\n");
  const rpc = (method: "main.repositories.list" | "workspace.list") =>
    handleObserver({projectConfig: saved.project.configPath, method, params:{refresh:true}});
  const initial = await rpc("main.repositories.list");
  assert.equal(initial.ok, true);
  assert.deepEqual((initial as any).result.repositories, []);
  const list = await rpc("workspace.list");
  assert.equal((list as any).result.workspaces[0].repositoryCount,0);
  assert.equal((list as any).result.capabilities.create,false);
  process.env.PATH = before.PATH;
  mkdirSync(join(folder,"child"));
  git(join(folder,"child"),"init","-q");
  assert.deepEqual((await scanProject(folder)).defaultRepositoryPaths, ["child"]);
  const updated = await rpc("main.repositories.list");
  assert.equal((updated as any).result.repositories[0]?.path,join(folder,"child"),JSON.stringify(updated));
  await saveProjectSetup({...input,repositories:["child"]});
  const existing = readFileSync(saved.project.configPath, "utf8");
  assert.equal(JSON.parse(existing).repositories[0].path, "child");
  await saveProjectSetup(input);
  assert.equal(readFileSync(saved.project.configPath,"utf8"), existing);
});
