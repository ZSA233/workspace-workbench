import {join} from 'node:path';
import {readFile} from './io/fs-promises.ts';
import {pdfAssetRequest,type PdfAssetRequest} from '../shared/pdf-assets.ts';

const directory={cMapUrl:'cmaps',standardFontDataUrl:'standard_fonts',wasmUrl:'wasm'};
export async function readPdfAsset(root:string|null,input:PdfAssetRequest){
  if(!root)throw Error('PDF resources are unavailable');
  const {kind,filename}=pdfAssetRequest.parse(input);
  const path=join(root,'node_modules','pdfjs-dist',directory[kind],filename);
  return (await readFile(path)).toString('base64');
}
