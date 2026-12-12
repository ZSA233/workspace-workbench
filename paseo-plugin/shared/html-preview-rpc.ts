import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';
const id=z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/);
const path=z.string().min(1).max(32768);
export const htmlOperation=z.discriminatedUnion('action',[
  z.object({action:z.literal('create'),requestId:id,version:z.string().optional()}),
  z.object({action:z.literal('read'),snapshotId:id,offset:z.number().int().nonnegative()}),
  z.object({action:z.enum(['validate','release']),snapshotId:id}),
  z.object({action:z.literal('cancel'),requestId:id}),
]);
export const htmlPreviewRpc=defineRpc({name:'workspace.workbench.html-preview',input:z.object({
  source:z.discriminatedUnion('kind',[
    z.object({kind:z.literal('workbench'),projectConfig:z.string().min(1),workspaceId:z.string().min(1),instance:z.string().min(1),path}),
    z.object({kind:z.literal('native'),workspaceId:z.string().min(1),path}),
  ]),operation:htmlOperation,
}),output:z.object({ok:z.boolean(),result:z.unknown().optional(),error:z.object({code:z.string(),message:z.string(),details:z.unknown().optional()}).optional()})});
