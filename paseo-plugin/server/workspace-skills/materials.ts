import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from '../io/fs.ts';
import { join } from 'node:path';
import { hash } from './installations.ts';
export class SkillMaterials {
  readonly root:string;
  constructor(stateRoot:string,scope:string){this.root=join(stateRoot,'workspace-skills','materials',hash(scope));}
  save(bytes:Buffer,source:Record<string,unknown>,mimeType:string){
    mkdirSync(this.root,{recursive:true,mode:0o700});const id=randomUUID(),sha256=hash(bytes);
    writeFileSync(join(this.root,id+'.bin'),bytes,{mode:0o600,flag:'wx'});
    const metadata={materialId:id,sha256,bytes:bytes.length,mimeType,observedAt:Date.now(),source,kind:'source-evidence'};
    writeFileSync(join(this.root,id+'.json'),JSON.stringify(metadata),{mode:0o600,flag:'wx'});return metadata;
  }
  read(id:unknown,offset:unknown=0,length:unknown=16384){
    if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))throw Error('skill_material_invalid');
    if(!Number.isSafeInteger(offset)||(offset as number)<0||!Number.isSafeInteger(length)||(length as number)<1||(length as number)>24576)throw Error('skill_material_range');
    const file=join(this.root,id+'.bin');if(!existsSync(file))throw Error('skill_material_outside_session');
    const bytes=readFileSync(file),metadata=JSON.parse(readFileSync(join(this.root,id+'.json'),'utf8'));
    if(hash(bytes)!==metadata.sha256)throw Error('skill_material_changed');
    const chunk=bytes.subarray(offset as number,(offset as number)+(length as number));
    return {...metadata,offset,encoding:'base64',data:chunk.toString('base64'),next:(offset as number)+chunk.length<bytes.length?(offset as number)+chunk.length:null};
  }
}
