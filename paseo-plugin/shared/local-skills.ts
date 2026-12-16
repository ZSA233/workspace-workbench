import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

export type LocalSkill = {
  id:string; name:string; description?:string; version:string; area:string; revision:number;
  installed:boolean; installedVersion?:string; modified:boolean; legacyCopies:number;
};

const text=z.string().min(1).max(4096);
// A stale v0.53.0 client must never turn a checkout install into a project-wide grant.
export const localSkillsRpc=defineRpc({
  name:'workspace.workbench.local-skills',
  input:z.discriminatedUnion('action',[
    z.object({projectConfig:text,action:z.literal('project.list')}).strict(),
    z.object({projectConfig:text,action:z.enum(['project.install','project.disable']),
      packageId:text,revision:z.number().int().nonnegative()}).strict(),
  ]),
  output:z.custom<LocalSkill[]>(),
});
