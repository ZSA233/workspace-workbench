import { createHash, randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from './io/fs.ts';
import { dirname, join } from 'node:path';
import type { ArchiveAsset, ArchiveMessage } from '../shared/extensions/project-communications/topics.ts';
import { artifactByteLimit } from '../shared/artifact-limits.ts';

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
type Original = { bytes: Buffer; mimeType: string };
type SavedMessage = { schemaVersion: 1; id: string; scope: string; message: ArchiveMessage };
type SavedAsset = { schemaVersion: 1; scope: string; materialId: string; assetId: string; sha256: string; size: number; mimeType: string };

/** Copies already shown to the user. Their identity is independent of live topics. */
export class TopicMaterialSnapshots {
  readonly root: string;
  readonly scope:string;
  constructor(stateRoot: string, scope: string) { this.root = join(stateRoot, 'extensions', 'topic-selections'); this.scope=scope; }
  private path(kind: string, id: string) { return join(this.root, kind, hash(id)); }
  private write(path: string, data: string | Buffer, once=false) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const temporary = path + '.' + randomUUID();
    writeFileSync(temporary, data, { mode: 0o600 });
    if(!once){renameSync(temporary,path);return true;}
    try{linkSync(temporary,path);return true;}
    catch(error){if((error as NodeJS.ErrnoException).code==='EEXIST')return false;throw error;}
    finally{unlinkSync(temporary);}
  }
  capture(message: ArchiveMessage): ArchiveMessage {
    const { materialId: _, ...body } = message;
    const id = hash(JSON.stringify([this.scope, body]));
    const path = this.path('messages', id);
    try { this.read(id); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      this.write(path, JSON.stringify({ schemaVersion: 1, id, scope: this.scope, message: body } satisfies SavedMessage));
    }
    return { ...body, materialId: id };
  }
  read(id: string): ArchiveMessage {
    const value: SavedMessage = JSON.parse(readFileSync(this.path('messages', id), 'utf8'));
    if (value.schemaVersion !== 1 || value.scope !== this.scope || value.id !== id || hash(JSON.stringify([value.scope, value.message])) !== id)
      throw Error('topic_material_reference_invalid');
    return { ...value.message, materialId: id };
  }
  private savedAsset(materialId: string, assetId: string): Original | undefined {
    let value: SavedAsset;
    try { value = JSON.parse(readFileSync(this.path('assets', materialId + ':' + assetId), 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    if (value.schemaVersion !== 1 || value.scope !== this.scope || value.materialId !== materialId || value.assetId !== assetId ||
      typeof value.mimeType!=='string' || typeof value.sha256!=='string' || !/^[a-f0-9]{64}$/.test(value.sha256) ||
      !Number.isSafeInteger(value.size) || value.size <= 0 || value.size > artifactByteLimit(value.mimeType)) throw Error('artifact_integrity_failed');
    let bytes:Buffer;
    try{bytes=readFileSync(this.path('bytes',value.sha256));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')throw Error('topic_material_copy_missing');throw error;}
    if (bytes.length !== value.size || hash(bytes) !== value.sha256) throw Error('artifact_integrity_failed');
    return { bytes, mimeType: value.mimeType };
  }
  async original(materialId: string, asset: ArchiveAsset, load: () => Promise<Original>): Promise<Original> {
    const message = this.read(materialId);
    if (!message.assets.some(item => item.id === asset.id)) throw Error('topic_material_reference_invalid');
    const saved = this.savedAsset(materialId, asset.id);
    if (saved) return saved;
    const data = await load(), sha256 = hash(data.bytes);
    if (!data.bytes.length || data.bytes.length > artifactByteLimit(data.mimeType)) throw Error('artifact_size_exceeded');
    if (asset.sha256 && asset.sha256 !== sha256) throw Error('artifact_integrity_failed');
    // Another reader may have finished while the request was in flight. Never
    // replace the bytes that reader already displayed under this material ID.
    const current = this.savedAsset(materialId, asset.id);
    if (current) return current;
    this.write(this.path('bytes', sha256), data.bytes);
    const value: SavedAsset = { schemaVersion: 1, scope: this.scope, materialId, assetId: asset.id, sha256, size: data.bytes.length, mimeType: data.mimeType };
    if(!this.write(this.path('assets', materialId + ':' + asset.id), JSON.stringify(value),true))return this.savedAsset(materialId,asset.id)!;
    return data;
  }
}
