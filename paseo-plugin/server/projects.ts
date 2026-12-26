import { withIo } from "./io/context.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from './io/fs.ts';
import { homedir } from "node:os";
import { dirname, join, relative, resolve, isAbsolute } from "node:path";

export type ProjectRoute = {
  configPath: string;
  sourceRoot: string;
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
    return { configPath, sourceRoot, stateRoot, workspaceRoot, recordsRoot, treesRoot, socketPath, displayName };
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
    const directory = realpathSync(input.directory);
    const contains = (root: string) => { const rel = relative(root, directory); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); };
    const matches = projects.filter((p) => contains(p.sourceRoot) || contains(p.workspaceRoot)).sort((a, b) => b.sourceRoot.length - a.sourceRoot.length);
    if (matches.length) return matches[0];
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
