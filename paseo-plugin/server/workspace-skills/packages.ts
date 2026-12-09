import { defaultMcpGatewayEntry } from '../mcp-gateway.ts';
import { existsSync, readFileSync } from '../io/fs.ts';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
export type SkillPackage = {id:string;name:string;version:string;files:Record<string,Buffer>};
/** Bundled with the installed plugin; never resolves a development checkout. */
export function skillPackage(id:string):SkillPackage {
  if(id!=='dingtalk-resources')throw Error('skill_package_unavailable');
  const installed=join(dirname(defaultMcpGatewayEntry()),'skill-packages');
  const root=existsSync(join(installed,id,'manifest.json'))?installed:fileURLToPath(new URL('../../skill-packages/',import.meta.url));
  const manifest=JSON.parse(readFileSync(join(root,id,'manifest.json'),'utf8')) as {id:string;name:string;version:string;files:string[]};
  const files:Record<string,Buffer>={};
  for(const path of manifest.files){if(!/^(SKILL\.md|references\/[a-z-]+\.md)$/.test(path))throw Error('skill_package_invalid');files[path]=readFileSync(join(root,id,path));}
  files['scripts/call.mjs']=hostSkillCaller(root);
  return {...manifest,files};
}


export function hostSkillCaller(root = join(dirname(defaultMcpGatewayEntry()), 'skill-packages')): Buffer {
  const installed = join(root, 'host-call.mjs');
  return readFileSync(existsSync(installed) ? installed : fileURLToPath(new URL('../../skill-packages/host-call.mjs', import.meta.url)));
}
