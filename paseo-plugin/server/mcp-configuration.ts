import { constants, existsSync, lstatSync, mkdirSync, openSync, closeSync, readFileSync, renameSync, unlinkSync, writeFileSync } from './io/fs.ts';
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { parse } from 'smol-toml';
import type { PluginBeforeRequests } from '@getpaseo/plugin/server';
import type { ProjectRoute } from './projects.ts';

export const workbenchMcpName = 'workspace-workbench';
type AgentSessionConfig = PluginBeforeRequests['agent.create']['config'];
type McpServerConfig = NonNullable<AgentSessionConfig['mcpServers']>[string];
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const record = (value: unknown): Record<string, any> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};

/** Names alone never establish ownership of a user's MCP server. */
export function isWorkbenchMcpServer(raw: unknown): boolean {
  const config = record(raw), headers = record(config.headers || config.http_headers);
  if (config.url && headers['X-Workbench-Gateway-Key'] && headers['X-Workbench-Project']) {
    try { const url = new URL(config.url); return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.pathname === '/mcp'; } catch { return false; }
  }
  // Recognize retired stdio registrations only so they can be removed/migrated.
  // The plugin no longer implements that transport or ships the referenced file.
  if (!Array.isArray(config.args)) return false;
  return config.args.some((arg: unknown) => {
    if (typeof arg !== 'string' || basename(arg) !== 'mcp.mjs' || !isAbsolute(arg)) return false;
    try { return JSON.parse(readFileSync(join(dirname(arg), 'package.json'), 'utf8')).name === 'workspace-workbench-paseo'; } catch { return false; }
  });
}

/** Replace owned aliases, preserve unrelated services, and never invent a new alias. */
export function sessionMcpServers(servers: Record<string, McpServerConfig> | undefined, gateway: McpServerConfig, name = workbenchMcpName) {
  const next = Object.fromEntries(Object.entries(servers || {}).filter(([, config]) => !isWorkbenchMcpServer(config)));
  if (next[name]) throw new Error('workbench_mcp_name_conflict');
  return { ...next, [name]: gateway };
}

export function sessionMcpConfiguration(config: Pick<AgentSessionConfig, 'mcpServers' | 'toolPolicy'>, gateway: McpServerConfig, name = workbenchMcpName) {
  const removed = new Set(Object.entries(config.mcpServers || {}).filter(([key, value]) => key !== name && isWorkbenchMcpServer(value)).map(([key]) => key));
  return { mcpServers: sessionMcpServers(config.mcpServers, gateway, name),
    ...(config.toolPolicy ? { toolPolicy: { ...config.toolPolicy, preapproved: config.toolPolicy.preapproved.filter(grant => !removed.has(grant.server)) } } : {}) };
}

type Migration = { path: string; backup: string; disabled: string[] };
const inside = (path: string, root: string) => { const value = relative(root, path); return !isAbsolute(value) && value !== '..' && !value.startsWith('../') && !value.startsWith('..\\'); };

/** Only project-local Codex entries belonging to this Workbench project migrate.
 * No tokens are written into project files; unrelated settings/comments survive. */
export function migrateLegacyProjectMcp(project: ProjectRoute, cwd: string, options: { dryRun?: boolean } = {}): Migration[] {
  const base = dirname(project.configPath), owner = basename(base) === '.workspace-workbench' ? dirname(base) : project.sourceRoot;
  const roots = new Set([owner]);
  for (let directory = resolve(cwd), count = 0; inside(directory, project.sourceRoot) && count < 32; directory = dirname(directory), count++) {
    roots.add(directory); if (directory === project.sourceRoot || dirname(directory) === directory) break;
  }
  return [...roots].flatMap(directory => {
    const path = join(directory, '.codex', 'config.toml');
    if (!existsSync(path)) return [];
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024 || lstatSync(dirname(path)).isSymbolicLink()) throw new Error('workbench_mcp_config_unavailable');
    const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    let before: string;
    try { before = readFileSync(descriptor, 'utf8'); } finally { closeSync(descriptor); }
    const parsed = parse(before), servers = record(parsed.mcp_servers);
    const names = new Set(Object.entries(servers).filter(([name, raw]) => {
      const config = record(raw), configuredProject = record(config.env).WORKBENCH_PROJECT_CONFIG || record(config.http_headers)['X-Workbench-Project'];
      return config.enabled !== false && isWorkbenchMcpServer(config)
        && (!configuredProject || resolve(directory, configuredProject) === project.configPath);
    }).map(([name]) => name));
    if (!names.size) return [];
    // Parse each header as TOML, including quoted/dotted keys; do not rewrite the file.
    const lines = before.split(/(?<=\n)/), sections: Array<{start: number; end: number; name: string}> = [];
    for (let index = 0; index < lines.length; index++) {
      if (!/^\s*\[/.test(lines[index])) continue;
      const header = parse(lines[index]), entries = Object.entries(record(header.mcp_servers));
      if (entries.length === 1 && names.has(entries[0][0]) && Object.keys(record(entries[0][1])).length === 0) {
        const end = lines.findIndex((line, at) => at > index && /^\s*\[/.test(line));
        sections.push({start: index, end: end < 0 ? lines.length : end, name: entries[0][0]});
      }
    }
    if (sections.length !== names.size) throw new Error('workbench_mcp_config_layout_unsupported');
    for (const section of sections.reverse()) {
      let enabled = -1;
      for (let index = section.start + 1; index < section.end; index++) if (/^\s*(?:enabled|"enabled"|'enabled')\s*=/.test(lines[index])) enabled = index;
      if (enabled >= 0) lines[enabled] = lines[enabled].replace(/(=\s*)true\b/, '$1false');
      else lines.splice(section.start + 1, 0, 'enabled = false # Workbench MCP is supplied by the native session' + (before.includes('\r\n') ? '\r\n' : '\n'));
    }
    const after = lines.join(''), check = record(parse(after).mcp_servers);
    if ([...names].some(name => record(check[name]).enabled !== false)) throw new Error('workbench_mcp_config_layout_unsupported');
    const backups = join(project.stateRoot, 'mcp-config-backups');
    const backup = join(backups, hash(path + ':' + before) + '.toml');
    if (options.dryRun) return [{ path, backup, disabled: [...names] }];
    mkdirSync(backups, { recursive: true, mode: 0o700 });
    if (!existsSync(backup)) writeFileSync(backup, before, { flag: 'wx', mode: 0o600 });
    if (lstatSync(backup).isSymbolicLink() || readFileSync(backup, 'utf8') !== before) throw new Error('workbench_mcp_backup_changed');
    const temporary = join(dirname(path), '.config.toml.workbench-' + randomUUID() + '.tmp');
    try {
      writeFileSync(temporary, after, { flag: 'wx', mode: stat.mode & 0o777 });
      const current = lstatSync(path);
      if (current.isSymbolicLink() || current.dev !== stat.dev || current.ino !== stat.ino || readFileSync(path, 'utf8') !== before) throw new Error('workbench_mcp_config_changed');
      renameSync(temporary, path);
    } finally { if (existsSync(temporary)) unlinkSync(temporary); }
    return [{ path, backup, disabled: [...names] }];
  });
}
