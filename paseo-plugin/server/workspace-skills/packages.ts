import { pluginRoot } from '../backend-manager.ts';
import { existsSync, readFileSync } from '../io/fs.ts';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { z } from 'zod';

export type SkillPackage = {id:string;name:string;version:string;files:Record<string,Buffer>};
// Only reviewed plugin assets can be installed. A package has no host access by default.
export const bundledIds = ['dingtalk-resources','lanhu-mcp'] as const;
const manifestSchema = z.object({
  id:z.enum(bundledIds), name:z.string().min(1), version:z.string().min(1),
  description:z.string().optional(), runtime:z.enum(['standalone','workbench']).default('standalone'),
  files:z.array(z.string().regex(/^(SKILL\.md|references\/[a-z0-9-]+\.md|scripts\/[a-z0-9-]+\.mjs)$/)),
});

function packageRoot(){
  // Prefer the assets shipped beside this module. Bundled hosts relocate server code.
  if(import.meta.url?.startsWith('file:')){
    const adjacent=fileURLToPath(new URL('../../skill-packages/',import.meta.url));
    if(existsSync(join(adjacent,'host-call.mjs')))return adjacent;
  }
  const root=pluginRoot();
  if(!root)throw Error('skill_package_unavailable');
  return join(root,'skill-packages');
}

export function packageManifest(id:string){
  if(!bundledIds.some(key=>key===id))throw Error('skill_package_unavailable');
  const manifest=manifestSchema.parse(JSON.parse(readFileSync(join(packageRoot(),id,'manifest.json'),'utf8')));
  if(manifest.id!==id || !manifest.files.includes('SKILL.md') ||
    (manifest.runtime==='workbench' && manifest.files.includes('scripts/call.mjs')))throw Error('skill_package_invalid');
  return manifest;
}

export function skillPackage(id:string):SkillPackage {
  const manifest=packageManifest(id);
  const root=packageRoot();
  const files:Record<string,Buffer>={};
  for(const path of manifest.files)files[path]=readFileSync(join(root,id,path));
  if(manifest.runtime==='workbench')files['scripts/call.mjs']=hostSkillCaller(root);
  return {...manifest,files};
}

export function hostSkillCaller(root = packageRoot()): Buffer {
  return readFileSync(join(root,'host-call.mjs'));
}
