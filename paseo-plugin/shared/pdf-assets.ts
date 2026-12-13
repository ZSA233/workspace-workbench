import {defineRpc} from '@getpaseo/plugin';
import {z} from 'zod';

// Only the pinned PDF.js distribution supplies these resources. No supplied URL or filesystem path.
export const pdfAssetRequest=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('cMapUrl'),filename:z.string().max(100).regex(/^[a-zA-Z0-9_-]+\.bcmap$/)}),
  z.object({kind:z.literal('standardFontDataUrl'),filename:z.string().max(100).regex(/^[a-zA-Z0-9_-]+\.(?:pfb|ttf)$/)}),
  z.object({kind:z.literal('wasmUrl'),filename:z.enum(['openjpeg.wasm','jbig2.wasm','qcms_bg.wasm'])}),
]);
export type PdfAssetRequest=z.infer<typeof pdfAssetRequest>;
export const pdfAssetRpc=defineRpc({name:'workspace.workbench.pdf-asset',input:pdfAssetRequest,output:z.string()});
