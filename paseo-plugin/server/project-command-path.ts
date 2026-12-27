import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { lstat, readFile, readdir, realpath } from './io/fs-promises.ts';
import type { ProjectRoute } from './projects.ts';

type Env = Record<string, string>;
const hash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const key = 'WORKBENCH_SESSION_TOOLS';
const inherited = 'WORKBENCH_SESSION_TOOLS_PATH_ID';
const registry = () => resolve(process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY ||
  join(homedir(), '.config/workspace-workbench/projects.json'));
const packs = () => join(dirname(registry()), 'session-tools');
export const sessionToolsPath = (config: string) => join(packs(), hash(config));

/** Undo only paths added by this feature. A path changed by the caller or
 * runtime stays caller-owned, including on resume after a pack is removed. */
export function withoutSessionTools(env: Env): Env {
  const root = env[key];
  if (!root || dirname(root) !== packs() || !/^[a-f0-9]{64}$/.test(relative(packs(), root))) return env;
  const clean = { ...env };
  const entries = clean.PATH?.split(delimiter);
  if (entries?.includes(join(root, 'bin'))) {
    clean.PATH = entries.filter(entry => entry !== join(root, 'bin')).join(delimiter);
    if (hash(clean.PATH) === env[inherited]) delete clean.PATH;
  }
  if (clean.ZDOTDIR === join(root, 'shell')) delete clean.ZDOTDIR;
  if (clean.BASH_ENV === join(root, 'shell/bash-env')) delete clean.BASH_ENV;
  delete clean[key];
  delete clean[inherited];
  return clean;
}

async function owned(path: string, directory = false, maxBytes = 0) {
  const stat = await lstat(path);
  if (stat.uid !== process.getuid?.() || stat.mode & 0o022 || (directory ? !stat.isDirectory() :
    !stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes)) throw Error('invalid_tool_permissions');
  return stat;
}

// Only an explicit user installation alongside the host's project registry
// can opt in. No project field, report or checkout can name an executable.
async function verifiedPack(project: ProjectRoute, cwd: string) {
  const root = sessionToolsPath(project.configPath);
  await owned(root, true);
  if (root.includes(delimiter) || await realpath(root) !== root) return;
  await owned(packs(), true);
  await owned(dirname(packs()), true);
  const location = await realpath(cwd);
  if (![project.sourceRoot, project.treesRoot].some(base => {
    const rel = relative(base, location);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  })) return;
  const path = join(root, 'manifest.json');
  await owned(path, false, 8192);
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  if (manifest?.schema !== 'workbench.session-tools/v1' || manifest.config !== project.configPath ||
      manifest.source !== project.sourceRoot || manifest.trees !== project.treesRoot) return;
  const expected = new Set(Object.keys(manifest.files ?? {}));
  const directories = manifest.loginShells === true ? ['bin', 'shell'] : ['bin'];
  const shell = ['.zshenv', '.zprofile', '.zlogin', '.zlogout', '.zshrc', 'bash-env'];
  for (const directory of directories) {
    const folder = join(root, directory);
    await owned(folder, true);
    const entries = await readdir(folder);
    if (entries.length < 1 || entries.length > 12 || (directory === 'shell' && entries.length !== shell.length)) return;
    for (const name of entries) {
      if (directory === 'bin' ? !/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/.test(name) : !shell.includes(name)) return;
      const file = join(folder, name);
      const stat = await owned(file, false, 512 * 1024);
      if (directory === 'bin' && !(stat.mode & 0o100)) return;
      const key = directory + '/' + name;
      if (!expected.delete(key) || hash(await readFile(file)) !== manifest.files[key]) return;
    }
  }
  if (expected.size) return;
  return { root, loginShells: manifest.loginShells === true };
}

export async function withSessionTools(project: ProjectRoute, cwd: string, env: Env, explicitPath: boolean): Promise<Env> {
  if (explicitPath || !process.getuid) return env;
  try {
    const pack = await verifiedPack(project, cwd);
    if (!pack) return env;
    const path = env.PATH ?? process.env.PATH;
    if (!path) return env;
    const result: Env = { ...env, [key]: pack.root, PATH: join(pack.root, 'bin') + delimiter + path };
    if (!env.PATH) result[inherited] = hash(path);
    if (pack.loginShells) {
      if ((env.ZDOTDIR ?? process.env.ZDOTDIR) === undefined) result.ZDOTDIR = join(pack.root, 'shell');
      if ((env.BASH_ENV ?? process.env.BASH_ENV) === undefined) result.BASH_ENV = join(pack.root, 'shell/bash-env');
    }
    return result;
  } catch { return env; } // The optional pack must never block an agent.
}
