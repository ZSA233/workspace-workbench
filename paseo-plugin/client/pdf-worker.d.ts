declare module 'pdfjs-dist/build/pdf.worker.min.mjs' {
  const bytes:Uint8Array;
  export default bytes;
}

// Browser-only subset. The package root declarations include a Node canvas implementation.
declare module 'pdfjs-dist/build/pdf.min.mjs' {
  export type RenderTask={promise:Promise<void>;cancel():void};
  type Viewport={width:number;height:number;rotation:number;userUnit:number;convertToViewportPoint(x:number,y:number):number[]};
  export class TextLayer {
    constructor(options:{container:unknown;viewport:Viewport;textContentSource:unknown});
    render():Promise<void>;
    cancel():void;
  }
  export type PDFPageProxy={
    getViewport(options:{scale:number}):Viewport;
    render(options:{canvas:unknown;viewport:Viewport;transform:number[]}):RenderTask;
    streamTextContent():unknown;
    cleanup():void;
  };
  export type OutlineItem={title:string;dest:string|any[]|null;items:OutlineItem[]};
  export type PDFDocumentProxy={
    numPages:number;
    getPage(number:number):Promise<PDFPageProxy>;
    getOutline():Promise<OutlineItem[]|null>;
    getDestination(name:string):Promise<any[]|null>;
    getPageIndex(ref:unknown):Promise<number>;
  };
  export type PDFDocumentLoadingTask={
    promise:Promise<PDFDocumentProxy>;destroy():Promise<void>;
    onPassword:(update:(password:string)=>void,reason:number)=>void;
  };
  export class PDFWorker {constructor(options:{port:unknown});destroy():void}
  export class PDFDataRangeTransport {
    constructor(length:number,data:Uint8Array,done:boolean);
    requestDataRange(begin:number,end:number):void;
    onDataRange(begin:number,data:Uint8Array):void;
  }
  export const PasswordResponses:{INCORRECT_PASSWORD:number};
  export function getDocument(options:{worker:PDFWorker;BinaryDataFactory:object;useWorkerFetch:boolean;disableWorkerRendering:boolean;disableStream:boolean;disableAutoFetch:boolean;rangeChunkSize:number;data?:Uint8Array;range?:PDFDataRangeTransport}):PDFDocumentLoadingTask;
}
