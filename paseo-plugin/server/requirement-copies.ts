import { createHash, randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from './io/fs.ts';
import { dirname, join } from 'node:path';
import type { RequirementDetail, RequirementAsset } from '../shared/extensions/project-communications/requirements.ts';
import { artifactByteLimit } from '../shared/artifact-limits.ts';
export const requirementHash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
type Original = { bytes: Buffer; mimeType: string };
// A list can be selected without a round trip. Keep a bounded set of the
// server's actual projections, never a client-supplied replacement. Only a
// detail, preview or original download needs a persistent copy.
const offered = new WeakMap<object, { rows: Map<string, string>; bytes: number }>();
export class RequirementCopies {
  readonly root: string;
  readonly scope: string;
  private readonly owner: object;
  constructor(root: string, scope: string, owner: object = {}) {
    this.root = root;
    this.scope = scope;
    this.owner = owner;
  }
  private path(kind: string, id: string) {
    return join(this.root, 'extensions', 'requirement-copies', kind, requirementHash(this.scope + ':' + id));
  }
  private save(path: string, data: string | Buffer) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const temporary = path + '.' + randomUUID();
    writeFileSync(temporary, data, { mode: 0o600 });
    try {
      linkSync(temporary, path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    } finally {
      unlinkSync(temporary);
    }
  }
  identify(record: Omit<RequirementDetail, 'materialId'>): RequirementDetail {
    return { ...record, materialId: requirementHash(this.scope + ':' + JSON.stringify(record)) };
  }
  offer(record: Omit<RequirementDetail, 'materialId'>): RequirementDetail {
    const text = JSON.stringify(record);
    const materialId = requirementHash(this.scope + ':' + text);
    const cache = offered.get(this.owner) || { rows: new Map<string, string>(), bytes: 0 };
    if (!cache.rows.delete(materialId)) cache.bytes += Buffer.byteLength(text);
    cache.rows.set(materialId, text);
    while (cache.rows.size > 256 || cache.bytes > 8 * 1024 * 1024) {
      const first = cache.rows.keys().next().value!;
      cache.bytes -= Buffer.byteLength(cache.rows.get(first)!);
      cache.rows.delete(first);
    }
    offered.set(this.owner, cache);
    return { ...record, materialId };
  }
  capture(record: Omit<RequirementDetail, 'materialId'>): RequirementDetail {
    const value = this.identify(record);
    this.save(this.path('records', value.materialId), JSON.stringify(record));
    return value;
  }
  read(materialId: string): RequirementDetail {
    const path = this.path('records', materialId);
    const cache = offered.get(this.owner);
    const staged = cache?.rows.get(materialId);
    const text = staged ?? readFileSync(path, 'utf8');
    if (requirementHash(this.scope + ':' + text) !== materialId) throw Error('requirement_copy_invalid');
    if (staged !== undefined && cache) {
      this.save(path, text);
      cache.rows.delete(materialId);
      cache.bytes -= Buffer.byteLength(text);
    }
    return { ...JSON.parse(text), materialId };
  }
  private assetPath(materialId: string, asset: RequirementAsset) {
    const record = this.read(materialId);
    const saved = record.assets.find((item) => item.id === asset.id);
    if (!saved) throw Error('requirement_copy_invalid');
    // Adding the pinned conversation to the same table snapshot must not
    // download its already-frozen images a second time.
    const owner = saved.contextId ? materialId : (record.tableMaterialId ?? materialId);
    return this.path('assets', owner + ':' + asset.id);
  }
  original(materialId: string, asset: RequirementAsset): Original {
    const meta = JSON.parse(readFileSync(this.assetPath(materialId, asset), 'utf8')) as {
      hash: string;
      mimeType: string;
      size: number;
    };
    const bytes = readFileSync(this.path('bytes', meta.hash));
    if (
      !bytes.length ||
      bytes.length !== meta.size ||
      bytes.length > artifactByteLimit(meta.mimeType) ||
      requirementHash(bytes) !== meta.hash ||
      (asset.sha256 && asset.sha256 !== meta.hash)
    )
      throw Error('artifact_integrity_failed');
    return { bytes, mimeType: meta.mimeType };
  }
  async freeze(materialId: string, asset: RequirementAsset, load: () => Promise<Original>) {
    try {
      return this.original(materialId, asset);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    const data = await load(),
      hash = requirementHash(data.bytes);
    if (
      !data.bytes.length ||
      data.bytes.length > artifactByteLimit(data.mimeType) ||
      (asset.sha256 && asset.sha256 !== hash) ||
      (asset.size !== undefined && data.bytes.length !== asset.size)
    )
      throw Error('artifact_integrity_failed');
    this.save(this.path('bytes', hash), data.bytes);
    this.save(
      this.assetPath(materialId, asset),
      JSON.stringify({ hash, mimeType: data.mimeType, size: data.bytes.length }),
    );
    return this.original(materialId, asset);
  }
}
