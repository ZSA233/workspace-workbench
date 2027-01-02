import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const recipe = new URL("../recipes/paseo/",import.meta.url);
const step = "web/integrate-workbench-open.mjs";
const launcher = `
export function createWorkspaceCreateCommands(context) {
  const { commands } = context;
  return { launch(selection,destination) {
    function openTarget(target) {
      if (destination.kind === "replace") {
        commands.tabs.replace(destination.tabId,target);
        return;
      }
      commands.tabs.create(target,{placement:paneLocalPlacement(destination.paneId)});
    }
    if(selection.kind==="target"){openTarget(selection.target);return;}
  }};
}`;
const actions = `import { selectExplorerSidebarPaneId } from "@/stores/workspace-layout-store";
const tabs = {
  open(){return {intent:"reveal"};},
  create(){return {intent:"new"};},
  preview(){selectExplorerSidebarPaneId(host.layout.getState(),workspaceKey);}
};`;

test("only the exact WW workspace home in the resolved Explorer opts into reveal",async t=>{
  const spec = JSON.parse(await readFile(new URL("recipe.json",recipe),"utf8"));
  assert.equal(spec.source_transforms.filter(s=>s===step).length,1);
  const root = await mkdtemp(join(tmpdir(),"ww-open-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const run = () => spawnSync(process.execPath,[fileURLToPath(new URL(step,recipe)),root],{encoding:"utf8"});
  assert.match(run().stdout,/skip: missing/);
  const dir=join(root,"packages/app/src/workspace/screen-model/internal");
  await mkdir(dir,{recursive:true});
  const src=join(dir,"create-commands.ts"),policy=join(dir,"commands.ts");
  await writeFile(src,launcher);
  await writeFile(policy,actions);
  const result=run();
  assert.equal(result.status,0,result.stderr);
  const applied=await readFile(src,"utf8");
  const code=ts.transpile(applied,{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022});
  const exports={};
  Function("exports","require","paneLocalPlacement",code)(exports,()=>({
    selectExplorerSidebarPaneId:(state,key)=>state[key],
  }),id=>id);
  const calls=[];
  const commands={tabs:Object.fromEntries(["replace","open","create"].map(k=>[k,()=>calls.push(k)]))};
  const {launch}=exports.createWorkspaceCreateCommands({commands,workspaceKey:"here",host:{layout:{getState:()=>({here:"restored-42"})}}});
  const home={kind:"plugin",pluginId:"workspace-workbench-paseo",panelId:"workspace-workbench-workspace",context:"workspace"};
  const place={kind:"open",paneId:"restored-42"};
  launch({kind:"target",target:home},place);
  launch({kind:"target",target:home},{kind:"replace",tabId:"original"});
  assert.deepEqual(calls,["open","replace"]);
  for(const change of [{kind:"file"},{pluginId:"other"},{context:"agent"},{panelId:"workspace-workbench-document"},{params:{path:"x"}},{identityKey:"key"}]){
    launch({kind:"target",target:{...home,...change}},place);
    assert.equal(calls.at(-1),"create");
  }
  for(const paneId of ["explorer",undefined,"main"]) {
    launch({kind:"target",target:home},{kind:"open",paneId});
    assert.equal(calls.at(-1),"create");
  }
  for(const [input,policySource] of [[applied,actions],[launcher.replace("tabs.create","tabs.open"),actions],
    [launcher.replace("openTarget","other"),actions],[launcher,actions.replace('"new"','"reveal"')],
    [launcher,actions.replaceAll("selectExplorerSidebarPaneId","resolveOther")]]){
    await writeFile(src,input);
    await writeFile(policy,policySource);
    const skipped=run();
    assert.equal(skipped.status,0,skipped.stderr);
    assert.match(skipped.stdout,/skip:/);
    assert.equal(await readFile(src,"utf8"),input);
  }
});
