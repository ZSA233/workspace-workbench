import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';
import type { SkillTarget } from './workspace-skills';

export type LocalSkillTarget = SkillTarget & {
  revision?:number; installed:boolean; modified:boolean; version?:string;
};
export type LocalSkill = {id:string; name:string; description?:string; version:string; targets:LocalSkillTarget[]};

const text=z.string().min(1).max(4096);
export const localSkillsRpc=defineRpc({
  name:'workspace.workbench.local-skills',
  input:z.object({
    projectConfig:text,action:z.enum(['list','install','remove']),packageId:text.optional(),
    workspaceId:text.optional(),instanceKey:text.optional(),cwd:text.optional(),revision:z.number().int().optional(),
  }),
  output:z.custom<LocalSkill[]>(),
});
