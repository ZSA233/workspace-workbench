import {defineRpc} from '@getpaseo/plugin';
import {z} from 'zod';
import {documentRequest} from './files.ts';

export const nativeDocumentInput=z.object({
  workspaceId:z.string().min(1).max(512),path:z.string().min(1).max(32768),
  request:documentRequest.optional(),
});
export const nativeDocumentRpc=defineRpc({name:'workspace.workbench.native-document',input:nativeDocumentInput,
  output:z.object({ok:z.boolean(),result:z.unknown().optional(),error:z.object({code:z.string(),message:z.string()}).optional()})});
