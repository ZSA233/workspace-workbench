import type {DocumentAsset} from '../shared/document.ts';
import {previewBytes} from '../shared/preview-registry.ts';
import {mediaSink,mediaURI,revokeMediaURI,decodeMedia,type MediaSink} from './document-media-platform.ts';

export type MarkdownAsset=(path:string,offset:number,version?:string)=>Promise<DocumentAsset>;

/** A rendered document owns its local images. Repeated references share one
 * validated read and one URI. No image can outlive a mode or file change. */
export function createMarkdownImages(read:MarkdownAsset){
  const images=new Map<string,Promise<string>>();
  const ready=new Map<string,MediaSink>();
  const waiting:Array<()=>void>=[];
  let active=0,bytes=0,generation=0;

  async function load(path:string,epoch:number){
    const check=()=>{if(epoch!==generation)throw Error('Document closed');};
    // Avoid issuing all 16 image reads alongside foreground navigation.
    if(active<3)active++;
    else await new Promise<void>(resume=>waiting.push(resume));
    let sink:MediaSink|undefined;
    try{
      let offset=0,version:string|undefined,mime='',size=0;
      for(;;){
        check();
        const value=await read(path,offset,version);
        check();
        if(!sink){
          size=value.size;version=value.version;mime=value.mime;
          if(!Number.isSafeInteger(size)||size<=0||size>previewBytes.inlineImage||!mime.startsWith('image/')||!version)
            throw Error('Invalid inline image');
          if(bytes+size>previewBytes.markdownImages)throw Object.assign(Error('Inline image budget exceeded'),{code:'image_preview_limit'});
          bytes+=size;
          sink=await mediaSink(size,mime);check();
        }
        const chunk=decodeMedia(value.data),end=offset+chunk.length;
        if(!chunk.length||end>size||value.size!==size||value.mime!==mime||value.version!==version||
          value.offset!==offset||value.nextOffset!==end||value.eof!==(end===size))throw Error('Image changed');
        await sink.write(chunk);check();offset=end;
        if(value.eof)break;
      }
      const data=await sink.finish();check();
      const uri=mediaURI(data);
      ready.set(uri,sink);
      return uri;
    }catch(error){
      await sink?.dispose().catch(()=>{});
      throw error;
    }finally{
      const next=waiting.shift();
      if(next)next();else active--;
    }
  }
  return {
    get(path:string){
      const cached=images.get(path);
      if(cached)return cached;
      const result=load(path,generation);
      images.set(path,result);
      return result;
    },
    clear(){
      generation++;
      for(const [uri,sink] of ready){
        revokeMediaURI(uri);
        void sink.dispose().catch(()=>{});
      }
      ready.clear();images.clear();bytes=0;
    },
  };
}
