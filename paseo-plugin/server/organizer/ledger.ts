import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { chmodSync, lstatSync, mkdirSync, readFileSync } from '../io/fs.ts';
import { DatabaseSync } from '../io/sqlite.ts';
import type { OrganizerRun } from '../../shared/organizer.ts';
import type { OrganizerLedger } from './storage.ts';

const sections = ['workspaces','targets','conversations'] as const;
type Section = typeof sections[number];
type Row = { json:string; current?:string; committed?:string };
type Index = Record<Section,Map<string,Row>>;
type Snapshot = { head:string; index:Index };
const emptyIndex = ():Index => ({workspaces:new Map(),targets:new Map(),conversations:new Map()});
const digest = (data:string) => createHash('sha256').update(data).digest('hex');
const invalid = () => Error('organizer_ledger_invalid');

function regular(path:string){
  try {
    const stat=lstatSync(path);
    if(!stat.isFile() || stat.isSymbolicLink())throw invalid();
    return stat;
  } catch(error){
    if((error as NodeJS.ErrnoException).code==='ENOENT')return;
    throw error;
  }
}

function validate(value:OrganizerLedger){
  if(value?.version!==1 || !Number.isSafeInteger(value.revision) ||
    !['jobs','runs','unlinked'].every(key=>Array.isArray(value[key])) ||
    !sections.every(key=>{
      const descriptor=Object.getOwnPropertyDescriptor(value,key);
      return descriptor && (descriptor.get || (descriptor.value && typeof descriptor.value==='object' && !Array.isArray(descriptor.value)));
    }))throw invalid();
  return value;
}

// Only the first import reads the old file. A failed import rolls back both
// the schema and rows. The original stays intact as a pre-upgrade backup.
function legacy(root:string):OrganizerLedger {
  const path=join(root,'ledger.json'), stat=regular(path);
  if(!stat)return {version:1,revision:0,workspaces:{},targets:{},conversations:{},jobs:[],runs:[],unlinked:[]};
  // Permit recovery of old files over the former limit, including the trailing newline.
  if(stat.size>128*1024*1024)throw invalid();
  const text=readFileSync(path,'utf8');
  try{return validate(JSON.parse(text));}catch{throw invalid();}
}

function decode(row:Row){
  const item=JSON.parse(row.json);
  if(row.current!==undefined)item.material=JSON.parse(row.current);
  if(row.committed!==undefined)item.committedMaterial=JSON.parse(row.committed);
  return item;
}

// Each read owns its mutable values. Unopened rows retain immutable serialized
// data even after another transaction replaces or removes the original content.
const untouched=new WeakMap<Function,Row|Map<string,Row>>();
function lazy(target:object,key:string,source:Row|Map<string,Row>,read:()=>unknown){
  const set=(value:unknown)=>Object.defineProperty(target,key,{value,configurable:true,enumerable:true,writable:true});
  const get=()=>{const value=read();set(value);return value;};
  untouched.set(get,source);
  Object.defineProperty(target,key,{configurable:true,enumerable:true,get,set});
}

function original(target:object,key:string){
  const get=Object.getOwnPropertyDescriptor(target,key)?.get;
  return get && untouched.get(get);
}

function view(snapshot:Snapshot):OrganizerLedger {
  const result=JSON.parse(snapshot.head);
  for(const section of sections){
    const rows=snapshot.index[section];
    lazy(result,section,rows,()=>{
      const items={};
      for(const [key,row] of rows)lazy(items,key,row,()=>decode(row));
      return items;
    });
  }
  return result;
}

function encode(section:Section,value:unknown):Row {
  if(section!=='workspaces')return {json:JSON.stringify(value)};
  const item=value as OrganizerLedger['workspaces'][string];
  const current=JSON.stringify(item.material),committed=JSON.stringify(item.committedMaterial);
  // Material identities use the entire payload, not Git fingerprints: dirty
  // status and production evidence can differ at the same commit.
  return {json:JSON.stringify({...item,material:current && digest(current),committedMaterial:committed && digest(committed)}),current,committed};
}

function load(db:DatabaseSync):Snapshot {
  const head=db.prepare('SELECT json FROM ledger WHERE id=1').get()?.json;
  if(typeof head!=='string')throw invalid();
  const index=emptyIndex(), materials=new Map<string,string>();
  for(const {hash,json} of db.prepare('SELECT hash,json FROM materials').all()){
    if(typeof json!=='string'||hash!==digest(json))throw invalid();
    materials.set(hash,json);
  }
  function payload(key:unknown){
    if(key==null)return;
    const data=materials.get(String(key));
    if(!data)throw invalid();
    return data;
  }
  for(const row of db.prepare('SELECT * FROM records ORDER BY position').all()){
    const section=row.section as Section;
    if(!sections.includes(section)||typeof row.json!=='string'||typeof row.id!=='string')throw invalid();
    index[section].set(row.id,{json:row.json,current:payload(row.current),committed:payload(row.committed)});
  }
  return {head,index};
}

function save(db:DatabaseSync,value:OrganizerLedger,previous:Index):Snapshot {
  // Progress and run updates never need to walk every Workspace or session.
  const keys=Object.keys(validate(value)).filter(key=>!sections.includes(key as Section));
  const head=JSON.stringify(Object.fromEntries(keys.map(key=>[key,value[key]]))),index=emptyIndex();
  const putBlob=db.prepare('INSERT OR IGNORE INTO materials(hash,json) VALUES (?,?)');
  const put=db.prepare(`INSERT INTO records(section,id,position,json,current,committed) VALUES (?,?,?,?,?,?)
    ON CONFLICT(section,id) DO UPDATE SET position=excluded.position,json=excluded.json,current=excluded.current,committed=excluded.committed`);
  const remove=db.prepare('DELETE FROM records WHERE section=? AND id=?');
  let prune=false;
  for(const section of sections){
    const old=previous[section];
    if(original(value,section)===old){index[section]=old;continue;}
    const items=value[section],next=index[section];
    const order=[...old.keys()];
    for(const key of Object.keys(items)){
      const saved=original(items,key);
      const row=saved && !(saved instanceof Map) ? saved : encode(section,items[key]);
      const prior=old.get(key), position=next.size;
      next.set(key,row);
      if(prior?.json===row.json && order[position]===key)continue;
      const ids=section==='workspaces'?JSON.parse(row.json):{};
      if(row.current!==undefined)putBlob.run(ids.material,row.current);
      if(row.committed!==undefined && row.committed!==row.current)putBlob.run(ids.committedMaterial,row.committed);
      put.run(section,key,position,row.json,ids.material??null,ids.committedMaterial??null);
      if(prior && section==='workspaces')prune=true;
    }
    for(const key of order)if(!next.has(key)){remove.run(section,key);if(section==='workspaces')prune=true;}
  }
  if(prune)db.exec(`DELETE FROM materials WHERE hash NOT IN (
    SELECT current FROM records WHERE current IS NOT NULL UNION SELECT committed FROM records WHERE committed IS NOT NULL)`);
  db.prepare('INSERT OR REPLACE INTO ledger(id,json) VALUES (1,?)').run(head);
  return {head,index};
}

export class OrganizerDatabase {
  private root:string;
  private db?:DatabaseSync;
  private cached?:Snapshot;
  private version?:number;
  private editing=false;
  private idle?:ReturnType<typeof setTimeout>;
  constructor(root:string){this.root=root;}

  private open(){
    // A project that the user leaves should not pin all of its serialized
    // material or a SQLite handle for the lifetime of the Paseo process.
    if(this.idle)this.idle.refresh();
    else this.idle=setTimeout(()=>this.close(),60_000).unref();
    if(this.db)return this.db;
    const path=join(this.root,'ledger.sqlite');
    mkdirSync(this.root,{recursive:true,mode:0o700});
    regular(path);
    const db=new DatabaseSync(path);
    try{
      chmodSync(path,0o600);
      db.exec('PRAGMA busy_timeout=1500; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
      const schema=db.prepare('PRAGMA user_version').get()?.user_version;
      if(schema===0){
        const original=legacy(this.root);
        db.exec(`CREATE TABLE run_data(id TEXT PRIMARY KEY,json TEXT NOT NULL);
          CREATE TABLE ledger(id INTEGER PRIMARY KEY CHECK(id=1),json TEXT NOT NULL);
          CREATE TABLE materials(hash TEXT PRIMARY KEY,json TEXT NOT NULL);
          CREATE TABLE records(section TEXT NOT NULL,id TEXT NOT NULL,position INTEGER NOT NULL,json TEXT NOT NULL,
            current TEXT REFERENCES materials(hash),committed TEXT REFERENCES materials(hash),PRIMARY KEY(section,id));
          PRAGMA user_version=1;`);
        save(db,original,emptyIndex());
        // Verify the persisted representation before accepting migration.
        const restored=view(load(db));
        if(!isDeepStrictEqual(restored,original))throw invalid();
      }else if(schema!==1)throw invalid();
      db.exec('COMMIT');
      this.db=db;
      return db;
    }catch(error){db.close();throw error;}
  }

  private snapshot(db:DatabaseSync){
    const version=Number(db.prepare('PRAGMA data_version').get()?.data_version);
    if(!this.cached || version!==this.version){
      this.cached=load(db);
      this.version=version;
    }
    return this.cached;
  }

  private rollback(db:DatabaseSync){
    try{db.exec('ROLLBACK');}catch{this.close();} // SQLITE_FULL may have already rolled back.
  }

  read(){
    const db=this.open();
    if(this.editing)return view(this.snapshot(db));
    db.exec('BEGIN');
    try{
      const result=view(this.snapshot(db));
      db.exec('COMMIT');
      return result;
    }catch(error){this.rollback(db);throw error;}
  }

  update(edit:(ledger:OrganizerLedger)=>void,run?:OrganizerRun){
    if(this.editing)throw Error('organizer_nested_update');
    const db=this.open();
    db.exec('BEGIN IMMEDIATE');
    this.editing=true;
    try{
      const snapshot=this.snapshot(db),value=view(snapshot);
      edit(value);
      value.revision++;
      value.jobs=value.jobs.slice(-40);
      value.runs=value.runs.slice(-30);
      if(run){
        db.prepare('INSERT OR REPLACE INTO run_data(id,json) VALUES (?,?)').run(run.id,JSON.stringify(run));
        db.prepare('DELETE FROM run_data WHERE id NOT IN (SELECT value FROM json_each(?))').run(JSON.stringify(value.runs.map(item=>item.id)));
      }
      const next=save(db,value,snapshot.index);
      db.exec('COMMIT');
      this.cached=next;
      return value;
    }catch(error){this.rollback(db);throw error;}
    finally{this.editing=false;}
  }

  run(id:string):OrganizerRun|undefined{
    const json=this.open().prepare('SELECT json FROM run_data WHERE id=?').get(id)?.json;
    return typeof json==='string'?JSON.parse(json):undefined;
  }

  // Usage and integration need associations only. Do not migrate or open a
  // long-lived writer as a side effect of a read by these consumers.
  targets(){
    const path=join(this.root,'ledger.sqlite');
    if(!regular(path))return legacy(this.root).targets;
    const db=new DatabaseSync(path,{readOnly:true});
    try{
      if(db.prepare('PRAGMA user_version').get()?.user_version!==1)throw invalid();
      return Object.fromEntries(db.prepare("SELECT id,json FROM records WHERE section='targets' ORDER BY position").all()
        .map(row=>[row.id,JSON.parse(String(row.json))])) as OrganizerLedger['targets'];
    }finally{db.close();}
  }

  close(){
    clearTimeout(this.idle);
    this.idle=undefined;
    this.db?.close();
    this.db=undefined;
    this.cached=undefined;
  }
}
