import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync } from '../io/fs.ts';
import { dirname, join, resolve, sep } from 'node:path';
import type { IntegrationRecord } from '../../shared/workspace-integration.ts';
import { writeOperation } from './operation-storage.ts';
import { WorkbenchError } from './storage.ts';

/** Experimental journals are separate from schema-v1 Workspace/organizer data. */
export class IntegrationStorage {
  readonly root: string;
  readonly configPath: string;
  constructor(stateRoot: string, configPath: string) { this.root = join(stateRoot, 'experimental-integrations'); this.configPath = configPath; }
  assertOwnedPath(path: string) {
    const absolute = resolve(path);
    if (absolute !== this.root && !absolute.startsWith(this.root + sep)) throw new WorkbenchError('integration_path_invalid', '合并临时路径越界');
    for (let p = absolute; p.startsWith(this.root); p = dirname(p)) {
      if (existsSync(p) && lstatSync(p).isSymbolicLink()) throw new WorkbenchError('integration_path_invalid', '合并临时路径不能是符号链接');
      if (p === this.root) break;
    }
    if (existsSync(this.root) && realpathSync(this.root) !== resolve(this.root)) throw new WorkbenchError('integration_path_invalid', '合并记录目录身份已变化');
  }
  path(id: string) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new WorkbenchError('integration_id_invalid', '无效合并操作号');
    const path = join(this.root, id, 'operation.json'); this.assertOwnedPath(path); return path;
  }
  get(id: string): IntegrationRecord {
    const path = this.path(id);
    if (!existsSync(path)) throw new WorkbenchError('integration_missing', '合并任务不存在');
    if (!lstatSync(path).isFile() || lstatSync(path).size > 2 * 1024 * 1024) throw new WorkbenchError('integration_record_invalid', '合并记录无效');
    const record = JSON.parse(readFileSync(path, 'utf8')) as IntegrationRecord;
    if (record.version !== 1 || record.operationId !== id || record.configPath !== this.configPath || !Array.isArray(record.repositories) || !Array.isArray(record.sources)) throw new WorkbenchError('integration_record_invalid', '合并记录身份不匹配');
    for (let i = 0; i < record.repositories.length; i++) {
      const repo = record.repositories[i];
      if (repo.stagePath !== join(this.root, id, 'trees', String(i)) || repo.resultRef !== `refs/workbench/integrations/${id}/${i}/result`
        || repo.sources.some((s, n) => s.ref !== `refs/workbench/integrations/${id}/${i}/source-${n}` || !/^[a-f0-9]{40,64}$/.test(s.head))) throw new WorkbenchError('integration_record_invalid', '合并仓库记录身份不匹配');
      this.assertOwnedPath(repo.stagePath);
    }
    return record;
  }
  list() {
    this.assertOwnedPath(this.root);
    if (!existsSync(this.root)) return [];
    return readdirSync(this.root).filter(name => /^[a-f0-9]{64}$/.test(name)).slice(0, 1000).map(id => this.get(id));
  }
  async save(record: IntegrationRecord) {
    const path = this.path(record.operationId); this.assertOwnedPath(dirname(path));
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 }); record.updatedAt = new Date().toISOString();
    await writeOperation(path, record);
  }
}
