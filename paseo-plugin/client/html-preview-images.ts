import {decode,encode} from './file-bytes.ts';
import type {DocumentAsset} from '../shared/document.ts';
import {HTML_CHUNK_BYTES,HTML_IMAGE_BYTES} from '../shared/html-preview.ts';
import {documentMedia} from '../shared/document-media.ts';

type Read=(url:string,offset:number,version?:string)=>Promise<DocumentAsset>;
type Request={id:number;url:string};

export async function readPreviewImage(read:Read,url:string,closed:()=>boolean){
  let bytes:Uint8Array|undefined,version:string|undefined,mime:string|undefined,offset=0;
  while(!closed()){
    const part=await read(url,offset,version);
    if(closed())break;
    if(!bytes){
      if(!Number.isSafeInteger(part.size)||part.size<=0||part.size>HTML_IMAGE_BYTES||!part.version||
        !/^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(part.mime))throw Error('Invalid image');
      bytes=new Uint8Array(part.size);version=part.version;mime=part.mime;
    }
    const data=decode(part.data);
    if(part.offset!==offset||part.version!==version||part.mime!==mime||part.size!==bytes.length||
      data.length!==Math.min(HTML_CHUNK_BYTES,bytes.length-offset)||part.nextOffset!==offset+data.length||
      part.eof!==(part.nextOffset===bytes.length))throw Error('Invalid image chunk');
    bytes.set(data,offset);offset=part.nextOffset;
    if(part.eof){
      if(documentMedia(bytes.subarray(0,4096),url)?.mime!==mime)throw Error('Invalid image signature');
      return 'data:'+mime+';base64,'+encode(bytes);
    }
  }
  throw Error('Preview closed');
}

// The frame gets only its own image responses. Never post bytes to a window
// that might have navigated or accept messages from nested or sibling frames.
export function bindPreviewImages(web:any,frame:()=>any,channel:string,read:Read,failed:(url:string)=>void){
  let closed=false,port:any,active=0;
  const queue:Request[]=[];
  function pump(){
    while(!closed&&active<2&&queue.length){
      const {id,url}=queue.shift()!;
      active++;
      void readPreviewImage(read,url,()=>closed).then(data=>{
        if(!closed)port.postMessage({id,data});
      },()=>{
        if(!closed){port.postMessage({id});failed(url.split(/[?#]/,1)[0].slice(0,180));}
      }).finally(()=>{active--;pump();});
    }
  }
  function connect(event:any){
    const source=frame()?.contentWindow;
    if(closed||port||!source||event.source!==source||event.origin!=='null'||event.data?.type!=='workbench-preview-images'||
      event.data.channel!==channel||event.ports?.length!==1)return;
    port=event.ports[0];
    web.removeEventListener('message',connect);
    port.onmessage=({data}:any)=>{
      if(closed||!Number.isSafeInteger(data?.id)||typeof data.url!=='string'||!data.url||data.url.length>2048)return;
      if(queue.length>=64){port.postMessage({id:data.id});return;}
      queue.push({id:data.id,url:data.url});pump();
    };
  }
  web.addEventListener('message',connect);
  return ()=>{closed=true;queue.length=0;web.removeEventListener('message',connect);port?.close();};
}
