import type {PDFDocumentProxy,PDFWorker,PDFDocumentLoadingTask} from 'pdfjs-dist/build/pdf.min.mjs';
import {previewBytes} from '../shared/preview-registry.ts';
import type {PdfAssetRequest} from '../shared/pdf-assets.ts';

const web=globalThis as any;
type Read=(offset:number)=>Promise<Uint8Array>;

/** PDF.js may coalesce several chunks into a single range, including a short final chunk. */
export async function pdfRange(begin:number,end:number,size:number,read:Read,live:()=>boolean){
  if(!Number.isSafeInteger(begin)||!Number.isSafeInteger(end)||begin<0||end<=begin||end>size||size>previewBytes.pdf)
    throw Error('Invalid PDF range');
  const bytes=new Uint8Array(end-begin);
  for(let offset=begin;offset<end;offset+=previewBytes.chunk){
    if(!live())return;
    const part=await read(offset);
    if(!live())return;
    if(part.length!==Math.min(previewBytes.chunk,size-offset))throw Error('Incomplete PDF range');
    bytes.set(part.subarray(0,end-offset),offset-begin);
  }
  return bytes;
}

type Options={
  size:number;read:Read;asset(input:PdfAssetRequest):Promise<Uint8Array>;
  ready(doc:PDFDocumentProxy):void;error(reason:unknown):void;
  password(update:(password:string)=>void,incorrect:boolean):void;
};

/** One local parser worker per open PDF. Document bytes only travel through
 * versioned reads. No navigation, document scripts, forms, or external fonts. */
export function openPdf(options:Options){
  let live=true,port:any,url='',worker:PDFWorker|undefined,task:PDFDocumentLoadingTask|undefined;
  function release(){
    if(!live)return;
    live=false;
    web.removeEventListener?.('pagehide',release);
    // Let PDF.js remove the document fonts and acknowledge Terminate before
    // retiring our worker. A stalled parser cannot hold a tab open indefinitely.
    const stop=()=>{worker?.destroy();port?.terminate();};
    if(task){
      const timer=setTimeout(stop,1500);
      void task.destroy().catch(()=>{}).finally(()=>{clearTimeout(timer);stop();});
    }else stop();
    if(url)web.URL.revokeObjectURL(url);
  }
  function fail(reason:unknown){if(live){release();options.error(reason);}}
  async function start(){
    if(!Number.isSafeInteger(options.size)||options.size<=0||options.size>previewBytes.pdf)
      throw Object.assign(Error('PDF preview limit'),{code:'media_preview_limit'});
    const [pdf,script,first]=await Promise.all([
      import('pdfjs-dist/build/pdf.min.mjs'),
      import('pdfjs-dist/build/pdf.worker.min.mjs',{with:{type:'bytes'}}),
      options.read(0),
    ]);
    if(!live)return;
    url=web.URL.createObjectURL(new web.Blob([script.default],{type:'text/javascript'}));
    port=new web.Worker(url,{type:'module',name:'Workbench PDF'});
    port.onerror=()=>fail(Error('PDF worker failed'));
    worker=new pdf.PDFWorker({port});
    class Ranges extends pdf.PDFDataRangeTransport {
      private pending=Promise.resolve();
      requestDataRange(begin:number,end:number){
        this.pending=this.pending.then(async()=>{
          if(!live)return;
          const data=await pdfRange(begin,end,options.size,options.read,()=>live);
          if(data&&live)this.onDataRange(begin,data);
        }).catch(fail);
      }
    }
    class LocalAssets {
      fetch(input:PdfAssetRequest){return options.asset(input);}
    }
    task=pdf.getDocument({
      worker, BinaryDataFactory:LocalAssets,useWorkerFetch:false,disableWorkerRendering:true,
      disableStream:true,disableAutoFetch:true,rangeChunkSize:previewBytes.chunk,
      ...(first.length===options.size?{data:first}:{range:new Ranges(options.size,first,true)}),
    });
    task.onPassword=(update:(password:string)=>void,reason:number)=>{if(live)options.password(update,reason===pdf.PasswordResponses.INCORRECT_PASSWORD);};
    const doc=await task.promise;
    if(live)options.ready(doc);
  }
  web.addEventListener?.('pagehide',release);
  void start().catch(fail);
  return release;
}
