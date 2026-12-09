import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

export const nativeFileRequest = z.object({
  workspaceId: z.string().min(1).max(512),
  path: z.string().min(1).max(32768),
  action: z.enum(['download', 'chunk', 'stat']),
  serverId: z.string().min(1).max(512).optional(),
  offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});
export const nativeFileRpc = defineRpc({ name: 'workspace.workbench.native-file', input: nativeFileRequest, output: z.unknown() });
export type NativeFileRequest = z.infer<typeof nativeFileRequest>;
export type NativeFileStat = { serverId: string; name: string; size: number; revision: string };
export type NativeFileDownload = NativeFileStat & { url: string };
