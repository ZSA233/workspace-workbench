import { readFile, readdir } from '../io/fs-promises.ts';
import { join } from 'node:path';
import type { CacheResource } from '../../shared/cache-management.ts';
import { registeredProjects } from '../projects.ts';
import { loadConfig, type Config } from './config.ts';
import { inside, WorkbenchError } from './storage.ts';

/** Inspect known task owners, never infer execution from the backend worker's state. */
export async function assertCacheIdle(resource: CacheResource, current: Config) {
  const configs = new Map([[current.configPath, current]]);
  for (const route of registeredProjects()) {
    try { const config = loadConfig(route.configPath); if (resource.scope === 'global' || resource.paths.some(path => inside(path, config.cacheRoot, true) || inside(config.cacheRoot, path, true))) configs.set(config.configPath, config); } catch {}
  }
  const read = async (path: string) => {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw new WorkbenchError('cache_task_status_unavailable', 'Could not verify active cache users'); }
  };
  for (const config of configs.values()) {
    const relevant = (id: string) => resource.scope !== 'workspace' || config.configPath !== current.configPath || !resource.references.length || resource.references.some(ref => ref.projectConfig === config.configPath && ref.workspaceId === id);
    for (const [directory, active] of [['prepare-operations', ['queued','running']]] as const) {
      const root = join(config.stateRoot, directory);
      const files = await readdir(root).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
      for (const file of files.filter(file => file.endsWith('.json'))) {
        const value = await read(join(root, file));
        if (!value || !relevant(value.workspaceId)) continue;
        if (active.includes(value.state)) throw new WorkbenchError('cache_in_use', 'Runtime preparation may be using this cache');
      }
    }
  }
  return [...configs.keys()];
}
