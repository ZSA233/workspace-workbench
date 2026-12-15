import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

// Matches the source-scoped native Blueprint contract in Communications.
export type OutboundRecipient = { id:string; kind:string; name:string; conversationId?:string; userId?:string; openDingTalkId?:string; lastActivityAt?:number; avatarUrl?:string; avatarAssetId?:string };
// A recent direct chat may only identify the conversation, not its peer.
function validTargetId(value?:string){
 return typeof value==='string' && !!value.trim() && !/^[-@]|[,\0\r\n]/.test(value) && new TextEncoder().encode(value).length<=512;
}
export function outboundIdentity(row:OutboundRecipient){
 if(row.kind==='group' && validTargetId(row.conversationId))return 'group:'+row.conversationId;
 if(row.kind==='direct'){
  // The sender always uses a nonempty userId ahead of openDingTalkId.
  if(row.userId)return validTargetId(row.userId)?'user:'+row.userId:undefined;
  if(validTargetId(row.openDingTalkId))return 'open:'+row.openDingTalkId;
 }
 return undefined;
}
export function recipientError(message:string){
 return ['outbound_person_unresolved','outbound_directory_conflict','outbound_target_missing','invalid_outbound_target'].some(code=>message.includes(code));
}
export type OutboundAvatar = {mimeType:string;base64:string};
export type OutboundPage = { snapshotId:string; items:OutboundRecipient[]; nextCursor:string; complete:boolean; diagnostic?:string; expiresAt:number };
export type OutboundFile = { id:string; name:string; bytes:number; sha256:string; expiresAt:number };
export type OutboundPart = OutboundFile & { state:string; attempt:number; error?:string; receipt?:Record<string,unknown> };
export type OutboundPreview = { id:string; accountId:string; botId?:string; sender:string; fallbackReason?:string; target:OutboundRecipient; files:OutboundFile[]; expiresAt:number };
export type OutboundDelivery = { id:string; previewId:string; accountId:string; botId?:string; sender:string; target:OutboundRecipient; files:OutboundPart[]; state:string; revision:number; execution:{state:string;waitReason?:string} };
export type OutboundSource = {id:string;name:string};
export type OutboundPreparation = { id:string; sourceId:string; state:'preparing'|'ready'|'sending'|'submitted'|'failed'; files:Array<{name:string;bytes:number}>; preview?:OutboundPreview; delivery?:OutboundDelivery; error?:string; needsRecipient?:boolean; updatedAt:number };
export const outboundEntry = z.union([
 z.object({source:z.literal('workspace').optional(),workspaceId:z.string().min(1),instance:z.string().min(1),path:z.string().min(1).max(32768),version:z.string().min(1)}),
 z.object({source:z.literal('native'),serverId:z.string().min(1).max(512),workspaceId:z.string().min(1).max(512),path:z.string().min(1).max(32768),version:z.string().regex(/^[a-f0-9]{64}$/)}),
]);
export type NativeOutboundEntry = Extract<z.infer<typeof outboundEntry>,{source:'native'}>;
export const outboundFileName=(path:string)=>path.replace(/\\/g,'/').split('/').at(-1)!;
const key=z.string().regex(/^[a-f0-9]{64}$/);
const requestId=z.string().min(1).max(128);
export const outboundRequest=z.discriminatedUnion('action',[
 z.object({action:z.literal('sources')}),
 z.object({action:z.literal('capabilities'),sourceId:z.string().min(1)}),
 z.object({action:z.literal('recipients'),sourceId:z.string().min(1),query:z.string().max(200).default(''),kind:z.enum(['all','group','direct']).default('all'),cursor:z.string().max(256).optional()}),
 z.object({action:z.literal('avatar'),sourceId:z.string().min(1),assetId:z.string().min(1).max(256)}),
 z.object({action:z.literal('prepare'),requestId,sourceId:z.string().min(1),snapshotId:key,recipientId:key,sender:z.enum(['bot-first','bot','user']).default('bot-first'),entries:z.array(outboundEntry).min(1).max(20)}),
 z.object({action:z.literal('preparation'),id:key}),
 z.object({action:z.literal('retarget'),id:key,requestId,sourceId:z.string().min(1),snapshotId:key,recipientId:key}),
 z.object({action:z.literal('resume'),id:key}),
 z.object({action:z.literal('fallback-user'),id:key,requestId}),
 z.object({action:z.literal('send'),id:key}),
 z.object({action:z.literal('control'),id:key,requestId,revision:z.number().int().positive(),command:z.enum(['cancel','retry-failed'])}),
 z.object({action:z.literal('history')}),
]);
export type OutboundRequest=z.infer<typeof outboundRequest>;
export type OutboundEntry=z.infer<typeof outboundEntry>;
export const outboundRpc=defineRpc({
 name:'workspace.workbench.communications-outbound',
 input:z.object({projectConfig:z.string().min(1),connectionRevision:z.number().int().positive().optional(),request:outboundRequest}),
 output:z.object({ok:z.boolean(),result:z.unknown().optional(),error:z.string().optional()}),
});
