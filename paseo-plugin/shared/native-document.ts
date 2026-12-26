import {defineRpc} from '@getpaseo/plugin';
import {z} from 'zod';
import {documentRequest} from './files.ts';

export const nativeDocumentInput=z.object({
  workspaceId:z.string().min(1).max(512),path:z.string().min(1).max(32768),
  request:documentRequest.optional(),
});
const owner=z.object({projectConfig:z.string(),workspaceId:z.string(),instance:z.string(),path:z.string(),label:z.string()});
export type PreviewOwner=z.infer<typeof owner>;
export const nativeDocumentRpc=defineRpc({name:'workspace.workbench.native-document',input:nativeDocumentInput,
  output:z.object({ok:z.boolean(),result:z.unknown().optional(),error:z.object({code:z.string(),message:z.string(),owner:owner.optional()}).optional()})});
