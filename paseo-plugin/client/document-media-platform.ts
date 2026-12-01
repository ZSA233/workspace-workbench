import { decode, encode, newFileId } from './file-bytes.ts';

const web=globalThis as any;
export type MediaSink={write(data:Uint8Array):Promise<void>;finish():Promise<unknown>;dispose():Promise<void>};
/** Large browser previews use an owned OPFS file; other clients keep bounded bytes. */
export async function mediaSink(size:number,mime:string):Promise<MediaSink>{
  if(size>=8*1024*1024&&web.Blob&&web.URL?.createObjectURL&&web.navigator?.storage?.getDirectory){
    try{
      const root=await web.navigator.storage.getDirectory(),directory=await root.getDirectoryHandle('workbench-media-previews',{create:true});
      // Best-effort collection after crashes. Ordinary close/eviction removes its own file.
      void(async()=>{let count=0;for await(const [name,entry]of directory.entries()){if(++count>64)break;if(entry.kind==='file'&&(await entry.getFile()).lastModified<Date.now()-86400000)await directory.removeEntry(name).catch(()=>{});}})().catch(()=>{});
      const id=newFileId(),handle=await directory.getFileHandle(id,{create:true});let writer:any;try{writer=await handle.createWritable();}catch(error){await directory.removeEntry(id).catch(()=>{});throw error;}let closed=false,disposed=false;
      return {write:bytes=>writer.write(bytes),finish:async()=>{await writer.close();closed=true;const file=await handle.getFile();if(file.size!==size)throw Error('Media cache is incomplete');return file.slice(0,size,mime);},dispose:async()=>{if(disposed)return;disposed=true;if(!closed)await writer.abort().catch(()=>{});await directory.removeEntry(id).catch(()=>{});}};
    }catch{/* Browser storage can be disabled; the same preview budget still bounds memory. */}
  }
  const chunks:Uint8Array[]=[];let length=0;
  return {write:async bytes=>{chunks.push(bytes);length+=bytes.length;},finish:async()=>{
    if(length!==size)throw Error('Media cache is incomplete');
    if(web.Blob&&web.URL?.createObjectURL){const blob=new web.Blob(chunks,{type:mime});chunks.length=0;return blob;}
    const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}chunks.length=0;return `data:${mime};base64,${encode(bytes)}`;
  },dispose:async()=>{chunks.length=0;}};
}
export const mediaURI=(value:unknown):string=>typeof value==='string'?value:web.URL.createObjectURL(value);
export const revokeMediaURI=(uri:string)=>{if(uri.startsWith('blob:'))web.URL?.revokeObjectURL(uri);};
export const decodeMedia=(value:string)=>decode(value);
