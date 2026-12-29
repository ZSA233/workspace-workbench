import { withIo } from "./io/context.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from './io/fs.ts';
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, isAbsolute, sep } from "node:path";

export type ProjectRoute = {
  configPath: string;
  sourceRoot: string;
  // Cross-directory projects use sourceRoot as a repository path base only.
  routing?: { area: string; linked: string[] };
  workspaceRoot: string;
  treesRoot: string;
  recordsRoot: string;
  stateRoot: string;
  socketPath: string;
  displayName: string;
};
const current = new AsyncLocalStorage<ProjectRoute>();

function localProjectConfigs(directory?: string): string[] {
  if (!directory) return [];
  let cursor: string;
  try {
    cursor = realpathSync(directory);
  } catch {
    return [];
  }
  const paths: string[] = [];
  while (true) {
    const candidate = join(cursor, ".workspace-workbench", "project.json");
    if (existsSync(candidate)) paths.push(candidate);
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return paths;
}

function configuredProjectPaths(directory?: string): string[] {
  const registry = process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY || join(homedir(), ".config", "workspace-workbench", "projects.json");
  let paths: string[] = [];
  try {
    const value = existsSync(registry) ? JSON.parse(readFileSync(registry, "utf8")) : null;
    if (value && Array.isArray(value.configs)) paths = value.configs.filter((path: unknown): path is string => typeof path === "string");
  } catch {
    paths = [];
  }
  const override = process.env.WORKSPACE_WORKBENCH_CONFIG;
  if (override) paths.push(override);
  paths.push(...localProjectConfigs(directory));
  return [...new Set(paths)];
}

function canonicalRoot(path: string) {
  try { return realpathSync(path); } catch { return path; }
}

function contains(root: string, directory: string) {
  const rel = relative(root, directory);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

function projectRoute(configPath: string): ProjectRoute | undefined {
  try {
    const value = JSON.parse(readFileSync(configPath, "utf8"));
    const base = dirname(configPath);
    const sourceRoot = canonicalRoot(resolve(base, value.sourceRoot || "."));
    const stateRoot = resolve(base, value.stateRoot || join(sourceRoot, ".workspace-workbench"));
    const workspaceRoot = canonicalRoot(resolve(base, value.workspaceRoot || join(stateRoot, "workspaces")));
    const recordsRoot = resolve(base, value.recordsRoot || join(workspaceRoot, "records"));
    const treesRoot = canonicalRoot(resolve(base, value.treesRoot || join(workspaceRoot, "trees")));
    const socket = value.socketPath || join(stateRoot, "observer.sock");
    const socketPath = socket === "auto"
      ? join(homedir(), ".config", "workspace-workbench", createHash("sha256").update(configPath).digest("hex").slice(0, 12) + ".sock")
      : socket.startsWith("~/") ? join(homedir(), socket.slice(2)) : resolve(base, socket);
    const displayName = value.project?.displayName || value.project?.id || "Workspace";
    const route: ProjectRoute = { configPath, sourceRoot, stateRoot, workspaceRoot, recordsRoot, treesRoot, socketPath, displayName };
    const area = dirname(base);
    if (basename(base) === ".workspace-workbench" && area !== sourceRoot && contains(sourceRoot, area)) {
      const linked: string[] = [];
      for (const repo of Array.isArray(value.repositories) ? value.repositories : []) {
        if (!repo?.path || typeof repo.path !== "string" || repo.enabled === false) continue;
        const path = canonicalRoot(resolve(sourceRoot, repo.path));
        if (path !== sourceRoot && contains(sourceRoot, path) && !contains(area, path)) linked.push(path);
      }
      route.routing = { area, linked };
    }
    return route;
  } catch { return; }
}

export function registeredProjects(options: { directory?: string } = {}): ProjectRoute[] {
  const projects = new Map<string, ProjectRoute>();
  for (const path of configuredProjectPaths(options.directory)) {
    let configPath: string;
    try { configPath = realpathSync(path); } catch { continue; }
    if (projects.has(configPath)) continue;
    const route = projectRoute(configPath);
    if (route) projects.set(configPath, route);
  }
  return [...projects.values()];
}

export function projectDirectory(project: ProjectRoute) {
  return project.routing?.area ?? project.sourceRoot;
}

// A project home or managed worktree takes precedence over another project's
// reference to one of its repositories. Equal claims never use registry order.
function directoryOwner(path: string, projects: ProjectRoute[]) {
  let directory: string;
  try { directory = realpathSync(path); } catch { return; }
  const matches = projects.flatMap(project => {
    const roots = [projectDirectory(project), project.workspaceRoot, project.treesRoot];
    const home = roots.filter(root => contains(root, directory));
    const candidates = home.length ? home : project.routing?.linked.filter(root => contains(root, directory));
    if (!candidates?.length) return [];
    return [{ project, primary: Boolean(home.length), length: Math.max(...candidates.map(root => root.length)) }];
  }).sort((a, b) => Number(b.primary) - Number(a.primary) || b.length - a.length);
  const [first, second] = matches;
  if (first && (!second || first.primary !== second.primary || first.length !== second.length)) return first.project;
}

// Scoped clients must never fall back to picking an unrelated registered project.
// The global picker still lists every registered project.
export function panelProjects(directory?: string) {
  const projects = registeredProjects({ directory });
  if (!directory) return projects;
  const owner = directoryOwner(directory, projects);
  return owner ? [{ ...owner, matchedDirectory: directory }] : [];
}

function includesConfig(paths: string[], configPath: string) {
  if (paths.includes(configPath)) return true;
  return paths.some(path => {
    try { return realpathSync(path) === configPath; } catch { return false; }
  });
}

// Most RPCs already carry a canonical config. Check membership on every call,
// including local discovery and registered symlinks, without opening unrelated
// projects. Directory routing below still compares all possible nested roots.
export function resolveProject(input: { projectConfig?: string; directory?: string }, projects?: ProjectRoute[]): ProjectRoute {
  if (input.projectConfig) {
    let configPath: string;
    try { configPath = realpathSync(input.projectConfig); }
    catch {
      const provided = projects?.find(p => p.configPath === resolve(input.projectConfig!));
      if (provided) return provided;
      throw new Error("project_not_registered");
    }
    const provided = projects?.find(p => p.configPath === configPath);
    if (provided) return provided;
    const paths = configuredProjectPaths(projects ? dirname(configPath) : input.directory);
    if (includesConfig(paths, configPath) || (!projects && includesConfig(localProjectConfigs(dirname(configPath)), configPath))) {
      const route = projectRoute(configPath);
      if (route) return route;
    }
    throw new Error("project_not_registered");
  }
  projects ??= registeredProjects({ directory: input.directory });
  if (input.directory) {
    const owner = directoryOwner(input.directory, projects);
    if (owner) return owner;
    throw new Error("project_not_registered");
  }
  if (projects.length === 1) return projects[0];
  throw new Error("project_selection_required");
}

export function currentProject(): ProjectRoute | undefined { return current.getStore(); }
export function withProject<T>(input: { projectConfig?: string; directory?: string }, operation: () => T): T {
  const route=resolveProject(input);
  return current.run(route, () => withIo(undefined,{project:route.configPath,projectName:route.displayName},operation));
}
