import { createHash, randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from './io/fs.ts';
import { dirname, join } from 'node:path';
import type { RequirementDetail, RequirementAsset } from '../shared/extensions/project-communications/requirements.ts';
import { artifactByteLimit } from '../shared/artifact-limits.ts';
export const requirementHash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
type Original = { bytes: Buffer; mimeType: string };
export class RequirementCopies {
  readonly root: string;
  readonly scope: string;
  constructor(root: string, scope: string) {
    this.root = root;
    this.scope = scope;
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
  capture(record: Omit<RequirementDetail, 'materialId'>): RequirementDetail {
    const value = this.identify(record);
    this.save(this.path('records', value.materialId), JSON.stringify(record));
    return value;
  }
  read(materialId: string): RequirementDetail {
    const text = readFileSync(this.path('records', materialId), 'utf8');
    if (requirementHash(this.scope + ':' + text) !== materialId) throw Error('requirement_copy_invalid');
    return { ...JSON.parse(text), materialId };
  }
  original(materialId: string, asset: RequirementAsset): Original {
    const record = this.read(materialId);
    if (!record.assets.some((item) => item.id === asset.id)) throw Error('requirement_copy_invalid');
    const meta = JSON.parse(readFileSync(this.path('assets', materialId + ':' + asset.id), 'utf8')) as {
      hash: string;
      mimeType: string;
      size: number;
    };
    const bytes = readFileSync(this.path('bytes', meta.hash));
    if (
      !bytes.length ||
      bytes.length !== meta.size ||
      bytes.length > artifactByteLimit(meta.mimeType) ||
      requirementHash(bytes) !== meta.hash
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
      this.path('assets', materialId + ':' + asset.id),
      JSON.stringify({ hash, mimeType: data.mimeType, size: data.bytes.length }),
    );
    return this.original(materialId, asset);
  }
}
