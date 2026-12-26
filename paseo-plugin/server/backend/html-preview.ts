import { randomUUID, createHash } from 'node:crypto';
import { HTML_CACHE_BYTES, HTML_CHUNK_BYTES, HTML_MAX_RESOURCES, HTML_PREVIEW_PROTOCOL, HTML_SNAPSHOT_BYTES, isHtmlPath, type HtmlOperation, type HtmlSnapshot } from '../../shared/html-preview.ts';
import { buildHtml, type HtmlFiles } from './html-preview-builder.ts';
import { WorkbenchError } from './storage.ts';
import {previewImageTarget} from './html-preview-images.ts';
const digest=(data:Buffer)=>createHash('sha256').update(data).digest('hex');
const TTL=5*60_000;
type Snapshot=Awaited<ReturnType<typeof buildHtml>>&{key:string;path:string;used:number;images?:Map<string,string>;reading:number;sent:number};
/** Generation-owned, bounded temporary snapshots. No project/history records are written. */
export class HtmlPreviews {
  private snapshots=new Map<string,Snapshot>();
  private active=new Map<string,AbortController>();
  private cancelled=new Set<string>();
  private closed=false;
  private timer?: ReturnType<typeof setInterval>;
  private remove(id: string) {
    this.snapshots.delete(id);
    if (!this.snapshots.size) { clearInterval(this.timer); this.timer = undefined; }
  }
  private sweep(){for(const [id,value]of this.snapshots)if(Date.now()-value.used>TTL)this.remove(id);}
  private used(){return [...this.snapshots.values()].reduce((n,s)=>n+s.bytes.length,0);}
  async request(files:HtmlFiles,path:string,operation:HtmlOperation){
    if(this.closed)throw new WorkbenchError('html_preview_expired','HTML preview is unavailable');
    this.sweep();const key=files.key+'\0'+path;
    if(operation.action==='cancel'){const id=key+'\0'+operation.requestId;this.cancelled.add(id);if(this.cancelled.size>256)this.cancelled.delete(this.cancelled.values().next().value!);this.active.get(id)?.abort();return {cancelled:true};}
    if(operation.action==='create'){
      if(!isHtmlPath(path))throw new WorkbenchError('html_unsupported','Select an HTML file');
      const id=key+'\0'+operation.requestId;
      if(this.cancelled.has(id))throw new WorkbenchError('html_cancelled','HTML preview cancelled');
      if(this.active.has(id)||this.active.size>=2||this.used()+(this.active.size+1)*HTML_SNAPSHOT_BYTES>HTML_CACHE_BYTES)throw new WorkbenchError('html_preview_busy','Close another HTML preview or retry shortly');
      const controller=new AbortController();this.active.set(id,controller);
      try{
        const imageChannel=operation.images&&files.image?randomUUID():undefined;
        const result=await buildHtml(files,path,controller.signal,imageChannel);
        if(operation.version&&result.version!==operation.version)throw new WorkbenchError('file_source_changed','File changed; refresh to preview');
        await this.validate(files,result.versions);
        if(controller.signal.aborted||this.closed)throw new WorkbenchError('html_cancelled','HTML preview cancelled');
        const snapshotId=randomUUID();this.snapshots.set(snapshotId,{...result,key:files.key,path,used:Date.now(),
          images:imageChannel?new Map():undefined,reading:0,sent:0});
        this.timer ??= setInterval(() => this.sweep(), 30_000).unref();
        return {protocol:HTML_PREVIEW_PROTOCOL,snapshotId,size:result.bytes.length,sha256:digest(result.bytes),version:result.version,warnings:result.warnings,
          ...(result.links.length?{links:result.links}:{}),...(imageChannel?{imageChannel}:{})} satisfies HtmlSnapshot;
      }finally{this.active.delete(id);}
    }
    const snapshot=this.snapshots.get(operation.snapshotId);
    // Even release rechecks ownership; an opaque ID is not a new read capability.
    if(!snapshot||snapshot.key!==files.key||snapshot.path!==path){if(operation.action==='release')return {released:true};throw new WorkbenchError('html_preview_expired','HTML preview expired; refresh');}
    if(operation.action==='release'){this.remove(operation.snapshotId);return {released:true};}
    if(operation.action==='image'){
      const {images}=snapshot,{offset,version,snapshotId}=operation;
      if(!images||!files.image||snapshot.reading>=2||!Number.isSafeInteger(offset)||offset<0||offset%HTML_CHUNK_BYTES||offset&&!version)
        throw new WorkbenchError('html_image_unavailable','Image unavailable in HTML preview');
      const target=previewImageTarget(path,operation.url);
      snapshot.reading++;
      try{
        await this.validate(files,snapshot.versions);
        const image=await files.image(target.path,offset,version||images.get(target.path));
        if(this.snapshots.get(snapshotId)!==snapshot)throw new WorkbenchError('html_preview_expired','HTML preview expired');
        if(image.mime!==target.mime||snapshot.sent+image.nextOffset-offset>HTML_SNAPSHOT_BYTES)
          throw new WorkbenchError('html_image_unavailable','Image unavailable in HTML preview');
        const prior=images.get(target.path);
        if(prior&&prior!==image.version)throw new WorkbenchError('file_source_changed','Image changed during preview');
        // Keep only recent version stamps. Paging through a large gallery
        // never retains its image buffers in the server snapshot.
        images.delete(target.path);
        images.set(target.path,image.version);
        if(images.size>HTML_MAX_RESOURCES)images.delete(images.keys().next().value!);
        snapshot.sent+=image.nextOffset-offset;
        snapshot.used=Date.now();
        return image;
      }catch(error){
        if((error as any).code==='file_source_changed')this.remove(snapshotId);
        throw error;
      }finally{snapshot.reading--;}
    }
    try{
      await this.validate(files,snapshot.versions);
      if(operation.action==='validate'&&snapshot.images)await this.validate(files,new Map(snapshot.images));
    }catch(error){this.remove(operation.snapshotId);throw error;}
    snapshot.used=Date.now();
    if(operation.action==='validate')return {valid:true};
    if(operation.action!=='read')throw new WorkbenchError('html_operation_invalid','Invalid HTML operation');
    const offset=operation.offset;
    if(offset%HTML_CHUNK_BYTES||offset>=snapshot.bytes.length)throw new WorkbenchError('html_offset_invalid','Invalid HTML preview offset');
    const data=snapshot.bytes.subarray(offset,offset+HTML_CHUNK_BYTES);
    return {snapshotId:operation.snapshotId,size:snapshot.bytes.length,offset,data:data.toString('base64'),sha256:digest(data)};
  }
  private async validate(files:HtmlFiles,versions:Map<string,string|null>){
    for(const [path,version]of versions){let current:string|null;try{current=await files.stat(path);}catch(error){if((error as any).code==='ENOENT')current=null;else throw error;}
      if(current!==version)throw new WorkbenchError('file_source_changed','HTML or a linked resource changed; refresh to read a consistent version');}
  }
  retire(keyPrefix:string){for(const [id,s]of this.snapshots)if(s.key.startsWith(keyPrefix))this.remove(id);for(const [id,controller]of this.active)if(id.startsWith(keyPrefix))controller.abort();}
  close(){this.closed=true;clearInterval(this.timer);this.timer=undefined;for(const c of this.active.values())c.abort();this.active.clear();this.snapshots.clear();this.cancelled.clear();}
}
