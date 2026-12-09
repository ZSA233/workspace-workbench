import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { z } from 'zod';
import {
  communicationsSkillCatalog, communicationsSkillsRpc, communicationsSkillSelections, communicationsSkillVersion,
} from '../../shared/communications-skills.ts';
import type { WorkbenchExtensions } from '../extensions.ts';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from '../io/fs.ts';
import { resolveProject } from '../projects.ts';
import { digest } from '../session-state.ts';

export async function manageCommunicationsSkills(
  input: z.infer<typeof communicationsSkillsRpc.input>,
  extensions: WorkbenchExtensions,
): Promise<z.infer<typeof communicationsSkillsRpc.output>> {
  const route = resolveProject(input);
  const settings = await extensions.connection(route.configPath, 'project-communications', 'read');
  if (settings.revision !== input.connectionRevision) throw Error('project_connection_changed');
  const { endpoint, projectId } = settings.connection;
  const key = digest([endpoint.replace(/\/$/, ''), projectId]);
  const file = join(route.stateRoot, 'workspace-skills', 'communications-' + key + '.json');
  const selections = () => existsSync(file)
    ? communicationsSkillSelections.parse(JSON.parse(readFileSync(file, 'utf8')))
    : { revision: 0, items: [] };

  if (input.action === 'list') {
    try {
      const source = await extensions.skillConnection(route.configPath, input.connectionRevision);
      const catalog = communicationsSkillCatalog.parse(await source.connection.archive('agent/skills'));
      source.current();
      if (new Set(catalog.items.map(item => item.id)).size !== catalog.items.length) throw Error('skill_catalog_invalid');
      return { catalog, selections: selections() };
    } catch (error) {
      if (error instanceof Error && error.message === 'project_connection_changed') throw error;
      return { catalogUnavailable: true, selections: selections() };
    }
  }

  // Selecting a version records an area preference only. Nothing from the
  // machine inventory is installed into provider discovery or added to MCP.
  const detail = async (id: string, version: string) => {
    const source = await extensions.skillConnection(route.configPath, input.connectionRevision);
    const path = 'agent/skills/' + encodeURIComponent(id) + '/versions/' + encodeURIComponent(version);
    const item = communicationsSkillVersion.parse(await source.connection.archive(path));
    source.current();
    if (item.id !== id || item.version !== version) throw Error('skill_version_mismatch');
    return { item, current: source.current };
  };
  if (input.action === 'detail') {
    const result = await detail(input.id, input.version);
    return { detail: result.item };
  }

  const candidate = input.action === 'select' ? await detail(input.id, input.version) : null;
  candidate?.current();
  const chosen = candidate?.item;
  if (chosen && (!chosen.enabled || !chosen.available)) throw Error('skill_version_unavailable');
  const current = selections();
  if (current.revision !== input.revision) throw Error('skill_selection_changed');
  const previous = current.items.find(item => item.id === input.id);
  if (chosen ? previous?.version === chosen.version : !previous) return { selections: current };
  const items = current.items.filter(item => item.id !== input.id);
  if (chosen) items.push({ id: chosen.id, version: chosen.version, name: chosen.name });
  const next = communicationsSkillSelections.parse({ revision: current.revision + 1, items });
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = file + '.' + randomUUID();
  writeFileSync(temporary, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
  renameSync(temporary, file);
  return { selections: next };
}
