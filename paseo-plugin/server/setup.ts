import { execFile } from './io/child-process.ts';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from './io/fs.ts';
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import type { ProjectRuntimeSettings, ProjectRuntimeSettingsUpdateInput, ProjectSetupScan, SetupRepository } from "../shared/setup.ts";
import { backendStatus, startBackend } from "./backend-manager.ts";
import { scanGitRoots } from "./backend/discovery-scan.ts";
import { handleObserver } from "./observer.ts";
import { projectDirectory, registeredProjects, resolveProject, type ProjectRoute } from "./projects.ts";

const execFileAsync = promisify(execFile);
const EXCLUDE_BLOCK_START = "# workspace-workbench:begin";
const EXCLUDE_BLOCK_END = "# workspace-workbench:end";
const SHARED_CONFIG_MARKER = "# workspace-workbench:shared-config";

type GitResult = { stdout: string };
type ConfigValue = Record<string, unknown>;

type ConfigLayout = {
  sourceRoot: string;
  workspaceRoot: string;
  treesRoot: string;
  recordsRoot: string;
  stateRoot: string;
};

const RUNTIME_TOOLS = new Set(["go", "python", "node"]);
const RUNTIME_VERSION = /^\d+(?:\.\d+){0,2}$/;

function slug(value: string): string {
  const result = value.trim().replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return result || "project";
}

function unixRelative(root: string, target: string): string {
  const value = relative(root, target).split(sep).join("/");
  return value || ".";
}

function inside(root: string, target: string): boolean {
  const value = unixRelative(root, target);
  return value === "." || (!value.startsWith("../") && value !== ".." && !value.startsWith("/"));
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value : fallback;
}

function readConfigValue(path: string): ConfigValue {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as ConfigValue : {};
  } catch {
    return {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function runtimeRequirements(value: unknown): Record<string, Record<string, string>> {
  if (!isRecord(value)) return {};
  const result: Record<string, Record<string, string>> = {};
  for (const [repository, configured] of Object.entries(value)) {
    if (!isRecord(configured)) continue;
    const tools: Record<string, string> = {};
    for (const [tool, version] of Object.entries(configured)) if (typeof version === "string") tools[tool] = version;
    result[repository] = tools;
  }
  return result;
}

function runtimeSettingsResponse(configPath: string): ProjectRuntimeSettings {
  const raw = readConfigValue(configPath);
  const toolchain = isRecord(raw.toolchain) ? raw.toolchain : {};
  const configuredMode = typeof toolchain.mode === "string" ? toolchain.mode : "";
  const configuredManager = typeof toolchain.manager === "string" ? toolchain.manager : "";
  const mode: ProjectRuntimeSettings["mode"] = configuredMode === "system" || configuredMode === "mise" || configuredMode === "auto"
    ? configuredMode
    : configuredManager === "system" ? "system" : "auto";
  const manager: ProjectRuntimeSettings["manager"] = mode === "system" || configuredManager === "system" ? "system" : "mise";
  const cache = isRecord(raw.cache) ? raw.cache : {};
  return {
    ok: true,
    configured: Boolean(raw.toolchain && isRecord(raw.toolchain)),
    mode,
    manager,
    managerPath: typeof toolchain.managerPath === "string" && toolchain.managerPath.trim() ? toolchain.managerPath.trim() : null,
    runtimePaths: Array.isArray(toolchain.runtimePaths) ? toolchain.runtimePaths.filter((value): value is string => typeof value === "string" && Boolean(value.trim())).map((value) => value.trim()) : [],
    requirements: runtimeRequirements(toolchain.repositories),
    cache: {
      enabled: cache.enabled !== false,
      root: typeof cache.root === "string" && cache.root.trim() ? cache.root.trim() : null,
    },
  };
}

function runtimeSettingsFallback(error?: { code: string; message: string }): ProjectRuntimeSettings {
  return {
    ok: false,
    configured: false,
    mode: "auto",
    manager: "mise",
    managerPath: null,
    runtimePaths: [],
    requirements: {},
    cache: { enabled: true, root: null },
    ...(error ? { error } : {}),
  };
}

function validateRuntimeRequirements(requirements: ProjectRuntimeSettingsUpdateInput["requirements"], configuredRepositories: Set<string>): void {
  for (const [repository, configured] of Object.entries(requirements)) {
    if (!repository.trim()) throw new Error("运行时要求中的仓库名称不能为空。");
    if (!configuredRepositories.has(repository)) throw new Error(`运行时要求引用了未配置的仓库：${repository}`);
    for (const [tool, version] of Object.entries(configured)) {
      if (!RUNTIME_TOOLS.has(tool) || !RUNTIME_VERSION.test(version)) {
        throw new Error(`不支持的运行时要求：${repository}/${tool}@${version}`);
      }
    }
  }
}

function applyRuntimeSettings(raw: ConfigValue, input: ProjectRuntimeSettingsUpdateInput): ConfigValue {
  const previousToolchain = isRecord(raw.toolchain) ? raw.toolchain : {};
  const toolchain: ConfigValue = {
    ...previousToolchain,
    mode: input.mode,
    manager: input.mode === "system" ? "system" : "mise",
    repositories: input.requirements,
  };
  if (input.managerPath) toolchain.managerPath = input.managerPath;
  else delete toolchain.managerPath;
  if (input.runtimePaths.length) toolchain.runtimePaths = input.runtimePaths;
  else delete toolchain.runtimePaths;
  raw.toolchain = toolchain;

  const previousCache = isRecord(raw.cache) ? raw.cache : {};
  const cache: ConfigValue = { ...previousCache, enabled: input.cacheEnabled };
  if (input.cacheRoot) cache.root = input.cacheRoot;
  else delete cache.root;
  raw.cache = cache;
  return raw;
}

function configLayout(configPath: string, raw: ConfigValue, defaultSourceRoot: string): ConfigLayout {
  const base = dirname(configPath);
  const sourceRoot = resolve(base, stringValue(raw.sourceRoot, relative(base, defaultSourceRoot) || "."));
  const stateRoot = resolve(base, stringValue(raw.stateRoot, "state"));
  const hasWorkspaceRoot = typeof raw.workspaceRoot === "string" && Boolean(raw.workspaceRoot.trim());
  const workspaceRoot = resolve(base, stringValue(raw.workspaceRoot, "."));
  const recordsRoot = resolve(base, stringValue(raw.recordsRoot, hasWorkspaceRoot ? join(workspaceRoot, "records") : "state/records"));
  const treesRoot = resolve(base, stringValue(raw.treesRoot, hasWorkspaceRoot ? join(workspaceRoot, "trees") : "worktrees"));
  return { sourceRoot, workspaceRoot, treesRoot, recordsRoot, stateRoot };
}

async function runGit(repository: string | null, args: string[], timeout = 3_000): Promise<string | null> {
  try {
    const command = repository ? ["-C", repository, ...args] : args;
    const result = await execFileAsync("git", command, { timeout, maxBuffer: 256 * 1024, encoding: "utf8" }) as GitResult;
    return result.stdout.trim();
  } catch {
    return null;
  }
}

async function resolveGitRoot(directory: string): Promise<string | null> {
  const value = await runGit(directory, ["rev-parse", "--show-toplevel"]);
  if (!value) return null;
  try {
    const root = realpathSync(value);
    return existsSync(join(root, ".git")) ? root : null;
  } catch {
    return null;
  }
}

async function inspectRepository(projectRoot: string, repositoryRoot: string, kind: SetupRepository["kind"], id: string): Promise<SetupRepository> {
  const repoPath = unixRelative(projectRoot, repositoryRoot);
  const branch = await runGit(repositoryRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const head = await runGit(repositoryRoot, ["rev-parse", "--verify", "HEAD"]);
  const status = await runGit(repositoryRoot, ["status", "--porcelain", "--untracked-files=all"]);
  const valid = (await runGit(repositoryRoot, ["rev-parse", "--is-inside-work-tree"])) === "true";
  return {
    id,
    name: basename(repositoryRoot) || id,
    repoPath,
    kind,
    branch,
    head,
    dirty: status === null ? null : Boolean(status),
    changedFiles: status === null ? null : status ? status.split("\n").length : 0,
    valid,
    selectedByDefault: false,
    ...(valid ? {} : { issue: "This directory is not a valid Git checkout." }),
  };
}

function repositoryId(projectRoot: string, repositoryRoot: string, used: Set<string>): string {
  const path = unixRelative(projectRoot, repositoryRoot);
  const base = slug(path === "." ? basename(projectRoot) : path.replaceAll("/", "-"));
  let value = base;
  let suffix = 2;
  while (used.has(value)) value = `${base}-${suffix++}`;
  used.add(value);
  return value;
}

export async function scanProject(directory: string): Promise<ProjectSetupScan> {
  let current: string;
  try {
    current = realpathSync(directory);
  } catch {
    throw new Error("当前工作目录不可用。");
  }
  const gitAvailable = (await runGit(null, ["--version"], 2_000)) !== null;
  const gitRoot = gitAvailable ? await resolveGitRoot(current) : null;
  const projectRoot = gitRoot || current;
  const registered = registeredProjects().find((project) => {
    try { return realpathSync(projectDirectory(project)) === projectRoot; }
    catch { return resolve(projectDirectory(project)) === projectRoot; }
  });
  const displayName = basename(projectRoot) || "Workspace";
  const used = new Set<string>();
  const repositoryRoots = new Map<string, { root: string; kind: SetupRepository["kind"] }>();
  const configPath = registered?.configPath || join(projectRoot, ".workspace-workbench", "project.json");
  const existing = existsSync(configPath) ? readConfigValue(configPath) : {};
  const discovery = isRecord(existing.discovery) ? existing.discovery : {};
  const layout = configLayout(configPath, existing, projectRoot);
  const scan = await scanGitRoots({ roots: [projectRoot], sourceRoot: projectRoot,
    maxDepth: typeof discovery.maxDepth === "number" ? Math.max(0, Math.min(12, discovery.maxDepth)) : 3,
    excludeNames: Array.isArray(discovery.exclude) ? discovery.exclude.filter((value): value is string => typeof value === "string") : [],
    excludePaths: [layout.stateRoot, layout.recordsRoot, layout.treesRoot, layout.workspaceRoot],
    followSymlinks: discovery.followSymlinks === true });
  if (gitAvailable) {
    if (gitRoot) repositoryRoots.set(gitRoot, { root: gitRoot, kind: "root" });
    for (const nested of scan.roots) {
      if (nested !== gitRoot && inside(projectRoot, nested)) repositoryRoots.set(nested, { root: nested, kind: "nested" });
    }
  }
  const roots = [...repositoryRoots.values()], repositories: SetupRepository[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, roots.length) }, async () => {
    while (next < roots.length) {
      const { root, kind } = roots[next++];
      const item = await inspectRepository(projectRoot, root, kind, repositoryId(projectRoot, root, used));
      repositories.push({ ...item, selectedByDefault: kind === "root" || !gitRoot });
    }
  }));
  repositories.sort((left, right) => left.repoPath.localeCompare(right.repoPath));
  return {
    projectRoot,
    displayName,
    configPath,
    configRelativePath: unixRelative(projectRoot, configPath),
    gitAvailable,
    gitRoot,
    repositories,
    defaultRepositoryPaths: repositories.filter((item) => item.selectedByDefault && item.valid).map((item) => item.repoPath),
    configExists: existsSync(configPath),
    scan: { incomplete: scan.incomplete, ...(scan.reason ? { reason: scan.reason } : {}), scannedDirectories: scan.scannedDirectories },
  };
}

function atomicWrite(path: string, value: string, mode = 0o600): void {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, value, { encoding: "utf8", mode });
  renameSync(temporary, path);
}

async function gitExcludePath(projectRoot: string): Promise<string | null> {
  const value = await runGit(projectRoot, ["rev-parse", "--git-path", "info/exclude"]);
  if (!value) return null;
  return value.startsWith("/") ? value : join(projectRoot, value);
}

async function isIgnored(projectRoot: string, path: string): Promise<boolean> {
  try {
    await execFileAsync("git", ["-C", projectRoot, "check-ignore", "--no-index", "-q", path], { timeout: 2_000, maxBuffer: 8 * 1024 });
    return true;
  } catch {
    return false;
  }
}

function ignoreEntry(projectRoot: string, target: string, directory: boolean): string | null {
  if (!inside(projectRoot, target)) return null;
  const value = unixRelative(projectRoot, target);
  if (value === ".") return null;
  return `/${value}${directory ? "/" : ""}`;
}

function runtimeIgnoreEntries(projectRoot: string, configPath: string, layout: ConfigLayout): string[] {
  const entries = [
    ignoreEntry(projectRoot, layout.stateRoot, true),
    ignoreEntry(projectRoot, layout.treesRoot, true),
    ignoreEntry(projectRoot, join(layout.workspaceRoot, ".workspace.lock"), false),
    ignoreEntry(projectRoot, join(layout.stateRoot, "backend"), true),
  ];
  return [...new Set(entries.filter((entry): entry is string => Boolean(entry)))].filter((entry) => entry !== ignoreEntry(projectRoot, configPath, false));
}

async function makeConfigShareable(projectRoot: string, configPath: string, runtimeIgnores: string[]): Promise<void> {
  const path = join(projectRoot, ".gitignore");
  let current = "";
  try { current = readFileSync(path, "utf8"); } catch { /* A repository may not have a project ignore file yet. */ }
  const lines = current.split(/\r?\n/);
  const configRelative = ignoreEntry(projectRoot, configPath, false) || "/.workspace-workbench/project.json";
  const desired = [SHARED_CONFIG_MARKER, `!${configRelative.slice(0, configRelative.lastIndexOf("/")) || "/"}/`, `!${configRelative}`, ...runtimeIgnores];
  while (lines.length && !lines.at(-1)) lines.pop();
  if (!lines.includes(SHARED_CONFIG_MARKER)) lines.push(...desired);
  else for (const entry of desired.slice(1)) if (!lines.includes(entry)) lines.push(entry);
  lines.push("");
  atomicWrite(path, `${lines.join("\n")}\n`, 0o644);
}

function makeConfigPrivate(projectRoot: string, configPath: string): void {
  const path = join(projectRoot, ".gitignore");
  let current = "";
  try { current = readFileSync(path, "utf8"); } catch { return; }
  const configRelative = ignoreEntry(projectRoot, configPath, false) || "/.workspace-workbench/project.json";
  const generatedRules = new Set([
    SHARED_CONFIG_MARKER,
    `!${configRelative.slice(0, configRelative.lastIndexOf("/")) || "/"}/`,
    `!${configRelative}`,
  ]);
  const sourceLines = current.split(/\r?\n/);
  if (!sourceLines.some((line) => generatedRules.has(line.trim()))) return;
  const lines = sourceLines.filter((line) => !generatedRules.has(line.trim()));
  while (lines.length && !lines.at(-1)) lines.pop();
  atomicWrite(path, `${lines.join("\n")}\n`, 0o644);
}

async function updateLocalExclude(projectRoot: string, configPath: string, shareConfig: boolean, runtimeIgnores: string[]): Promise<void> {
  const path = await gitExcludePath(projectRoot);
  if (!path) return;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  let current = "";
  try { current = readFileSync(path, "utf8"); } catch { /* Git creates this file lazily. */ }
  const lines = current.split(/\r?\n/);
  const start = lines.indexOf(EXCLUDE_BLOCK_START);
  const end = start >= 0 ? lines.indexOf(EXCLUDE_BLOCK_END, start + 1) : -1;
  if (start >= 0 && end >= 0) lines.splice(start, end - start + 1);
  while (lines.length && !lines.at(-1)) lines.pop();
  lines.push(EXCLUDE_BLOCK_START);
  const configEntry = ignoreEntry(projectRoot, configPath, false);
  if (!shareConfig && configEntry) lines.push(configEntry);
  lines.push(...runtimeIgnores);
  lines.push(EXCLUDE_BLOCK_END, "");
  atomicWrite(path, `${lines.join("\n")}\n`, 0o600);
}

function registryPath(): string {
  return process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY || join(homedir(), ".config", "workspace-workbench", "projects.json");
}

function registerProject(configPath: string): void {
  const path = registryPath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  let configs: string[] = [];
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as { configs?: unknown };
    if (Array.isArray(value.configs)) configs = value.configs.filter((item): item is string => typeof item === "string");
  } catch { /* A missing or damaged index is rebuilt from this project. */ }
  if (!configs.includes(configPath)) configs.push(configPath);
  atomicWrite(path, `${JSON.stringify({ configs }, null, 2)}\n`);
}

export async function saveProjectSetup(input: { directory: string; repositories: string[]; shareConfig: boolean }) {
  const scan = await scanProject(input.directory);
  const localConfig = join(scan.projectRoot, ".workspace-workbench", "project.json");
  if (scan.configExists && (scan.configPath !== localConfig || !input.repositories.length)) {
    const route = resolveProject({ projectConfig: scan.configPath });
    return {
      project: { configPath: route.configPath, sourceRoot: route.sourceRoot, workspaceRoot: route.workspaceRoot, displayName: route.displayName },
      backend: await startBackend(route.configPath),
    };
  }
  const available = new Map(scan.repositories.map((repository) => [repository.repoPath, repository]));
  const selectedPaths = [...new Set(input.repositories)];
  const selected = selectedPaths.map((path) => available.get(path));
  if (selected.some((repository) => !repository || !repository.valid)) throw new Error("请选择有效的 Git 仓库。");
  // Empty selection is a local folder project. Never interpret a stale
  // folder request as consent to initialize an enclosing Git repository.
  if (!selected.length && (scan.gitRoot || input.shareConfig)) throw new Error("请重新扫描目录并确认仓库范围。");
  const configDirectory = join(scan.projectRoot, ".workspace-workbench");
  const configPath = join(configDirectory, "project.json");
  mkdirSync(configDirectory, { recursive: true, mode: 0o700 });
  const previous = existsSync(configPath) ? readConfigValue(configPath) : {};
  const layout = configLayout(configPath, previous, scan.projectRoot);
  const previousProject = previous.project && typeof previous.project === "object" && !Array.isArray(previous.project)
    ? previous.project as ConfigValue
    : {};
  const previousDiscovery = previous.discovery && typeof previous.discovery === "object" && !Array.isArray(previous.discovery)
    ? previous.discovery as ConfigValue
    : {};
  const value = {
    // Setup is also used to refresh an existing project. Keep every unknown
    // but valid extension (agent bridge, toolchain, limits, review, adapter)
    // instead of silently replacing it with a minimal config.
    ...previous,
    schemaVersion: 1,
    project: { ...previousProject, id: slug(stringValue(previousProject.id, scan.displayName)), displayName: scan.displayName },
    sourceRoot: stringValue(previous.sourceRoot, relative(configDirectory, scan.projectRoot) || "."),
    workspaceRoot: stringValue(previous.workspaceRoot, "."),
    recordsRoot: stringValue(previous.recordsRoot, unixRelative(configDirectory, layout.recordsRoot)),
    treesRoot: stringValue(previous.treesRoot, unixRelative(configDirectory, layout.treesRoot)),
    stateRoot: stringValue(previous.stateRoot, unixRelative(configDirectory, layout.stateRoot)),
    socketPath: stringValue(previous.socketPath, "auto"),
    discovery: {
      ...previousDiscovery,
      mode: "hybrid",
      roots: ["."],
      maxDepth: 3,
      exclude: Array.isArray(previousDiscovery.exclude) ? previousDiscovery.exclude : [],
      followSymlinks: false,
    },
    repositories: selected.map((repository) => ({
      id: repository!.id,
      path: repository!.repoPath,
      displayName: repository!.name,
      enabled: true,
    })),
    mainWorkspace: { displayName: "Main workspace" },
    management: { enabled: true },
  };
  atomicWrite(configPath, `${JSON.stringify(value, null, 2)}\n`);
  if (selected.length) {
    const runtimeIgnores = runtimeIgnoreEntries(scan.projectRoot, configPath, layout);
    if (input.shareConfig) await makeConfigShareable(scan.projectRoot, configPath, runtimeIgnores);
    else makeConfigPrivate(scan.projectRoot, configPath);
    await updateLocalExclude(scan.projectRoot, configPath, input.shareConfig, runtimeIgnores);
  }
  registerProject(configPath);
  const backend = await startBackend(configPath);
  return {
    project: {
      configPath,
      sourceRoot: layout.sourceRoot,
      workspaceRoot: layout.workspaceRoot,
      displayName: scan.displayName,
    },
    backend,
  };
}

function describeStoragePath(projectRoot: string, target: string, location?: "project" | "external" | "user") {
  const path = resolve(target);
  const relativeValue = unixRelative(projectRoot, path);
  const inProject = inside(projectRoot, path);
  return {
    path,
    relativePath: location === "user" || !inProject ? null : relativeValue,
    location: location || (inProject ? "project" : "external"),
  };
}

async function projectIgnoreMode(route: ProjectRoute): Promise<"local" | "shared" | "ignored" | "external" | "unavailable"> {
  if (!inside(route.sourceRoot, route.configPath)) return "external";
  const excludePath = await gitExcludePath(route.sourceRoot);
  if (!excludePath) return "unavailable";
  const configRelative = unixRelative(route.sourceRoot, route.configPath);
  if (!(await isIgnored(route.sourceRoot, configRelative))) return "shared";
  try {
    const exclude = readFileSync(excludePath, "utf8").split(/\r?\n/).map((line) => line.trim());
    if (exclude.includes(`/${configRelative}`) || exclude.includes(configRelative) || exclude.includes(EXCLUDE_BLOCK_START)) return "local";
  } catch {
    // A Git repository may expose an exclude path before the file exists.
  }
  return "ignored";
}

export async function handleProjectStorage(input: { projectConfig: string }) {
  const route = resolveProject({ projectConfig: input.projectConfig });
  return {
    projectRoot: route.sourceRoot,
    config: describeStoragePath(route.sourceRoot, route.configPath),
    workspaces: describeStoragePath(route.sourceRoot, route.workspaceRoot),
    worktrees: describeStoragePath(route.sourceRoot, route.treesRoot),
    records: describeStoragePath(route.sourceRoot, route.recordsRoot),
    state: describeStoragePath(route.sourceRoot, route.stateRoot),
    socket: describeStoragePath(route.sourceRoot, route.socketPath, "user"),
    ignoreMode: await projectIgnoreMode(route),
  };
}

export async function handleProjectSetupScan(input: { directory: string }): Promise<ProjectSetupScan> {
  return scanProject(input.directory);
}

export async function handleProjectSetupSave(input: { directory: string; repositories: string[]; shareConfig: boolean }) {
  return saveProjectSetup(input);
}

export async function handleProjectBackendStart(input: { projectConfig: string }) {
  return startBackend(input.projectConfig);
}

export async function handleProjectBackendStatus(input: { projectConfig: string }) {
  return backendStatus(input.projectConfig);
}

export async function handleProjectRuntimeSettingsGet(input: { projectConfig: string }): Promise<ProjectRuntimeSettings> {
  try {
    const route = resolveProject({ projectConfig: input.projectConfig });
    return runtimeSettingsResponse(route.configPath);
  } catch (error) {
    return runtimeSettingsFallback({ code: "project_runtime_settings_unavailable", message: error instanceof Error ? error.message : "项目运行时设置不可用" });
  }
}

export async function handleProjectRuntimeSettingsUpdate(input: ProjectRuntimeSettingsUpdateInput): Promise<ProjectRuntimeSettings> {
  try {
    const route = resolveProject({ projectConfig: input.projectConfig });
    const previous = readConfigValue(route.configPath);
    const configuredRepositories = new Set(
      Array.isArray(previous.repositories)
        ? previous.repositories.flatMap((repository) => isRecord(repository) && typeof repository.id === "string" ? [repository.id] : [])
        : [],
    );
    validateRuntimeRequirements(input.requirements, configuredRepositories);
    atomicWrite(route.configPath, `${JSON.stringify(applyRuntimeSettings({ ...previous }, input), null, 2)}\n`);
    const reloaded = await handleObserver({ method: "observer.reload", params: {}, projectConfig: route.configPath });
    if (!reloaded.ok) {
      atomicWrite(route.configPath, `${JSON.stringify(previous, null, 2)}\n`);
      return runtimeSettingsFallback(reloaded.error || { code: "project_runtime_settings_reload_failed", message: "运行时设置未能应用" });
    }
    return runtimeSettingsResponse(route.configPath);
  } catch (error) {
    return runtimeSettingsFallback({ code: "project_runtime_settings_update_failed", message: error instanceof Error ? error.message : "项目运行时设置保存失败" });
  }
}
