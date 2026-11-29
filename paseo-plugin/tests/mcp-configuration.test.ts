import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parse } from 'smol-toml';
import { isWorkbenchMcpServer, migrateLegacyProjectMcp, sessionMcpConfiguration, sessionMcpServers } from '../server/mcp-configuration.ts';
import type { ProjectRoute } from '../server/projects.ts';

function fixture() {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'wb-mcp-config-'))), plugin=join(root,'old-plugin'); mkdirSync(plugin);
  writeFileSync(join(plugin,'package.json'),JSON.stringify({name:'workspace-workbench-paseo',version:'0.10.6'}));
  const configPath=join(root,'project.json');writeFileSync(configPath,'{}');
  const project={configPath,sourceRoot:root,stateRoot:join(root,'state'),workspaceRoot:join(root,'state/workspaces'),recordsRoot:join(root,'state/records'),treesRoot:join(root,'state/trees'),socketPath:join(root,'s.sock'),displayName:'Fixture'} satisfies ProjectRoute;
  const stdio={type:'stdio' as const,command:process.execPath,args:[join(plugin,'mcp.mjs')]};
  const gateway={type:'http' as const,url:'http://127.0.0.1:1234/mcp',headers:{'X-Workbench-Gateway-Key':'fixture','X-Workbench-Project':configPath,Authorization:'Bearer private-session'},alwaysLoad:false};
  mkdirSync(join(root,'.codex')); const path=join(root,'.codex/config.toml');
  return {root,project,stdio,gateway,path,close:()=>rmSync(root,{recursive:true,force:true})};
}

test('one canonical runtime entry replaces verified aliases and preserves unrelated services',()=>{
  const f=fixture();try {
    const unrelated={type:'http' as const,url:'https://unrelated.example/mcp'};
    const previous={unrelated,workspace_workbench:f.stdio,'workspace-workbench':f.gateway,'workspace-workbench-session':f.gateway};
    const once=sessionMcpServers(previous,f.gateway),twice=sessionMcpServers(once,f.gateway);
    assert.deepEqual(Object.keys(once).sort(),['unrelated','workspace-workbench']); assert.deepEqual(once,twice);assert.deepEqual(once.unrelated,unrelated);
    assert.equal(once['workspace-workbench'].alwaysLoad,false);
    assert.deepEqual(Object.keys(sessionMcpServers(previous,f.gateway,'workspace-workbench-report')).sort(),['unrelated','workspace-workbench-report']);
    assert.throws(()=>sessionMcpServers({'workspace-workbench':unrelated},f.gateway),/name_conflict/);
    assert.equal(isWorkbenchMcpServer({...f.stdio,args:[join(f.root,'another/mcp.mjs')]}),false);
  }finally{f.close();}
});

test('removing owned server aliases cannot recreate them through stale tool-policy grants',()=>{
  const f=fixture();try {
    const unrelated={kind:'mcp' as const,server:'notes',tool:'read'};
    const config=sessionMcpConfiguration({mcpServers:{workspace_workbench:f.stdio},toolPolicy:{preapproved:[unrelated,{kind:'mcp',server:'workspace_workbench',tool:'workbench_workspace_create'}]}},f.gateway);
    assert.deepEqual(config.toolPolicy?.preapproved,[unrelated]);assert.deepEqual(Object.keys(config.mcpServers),['workspace-workbench']);
  }finally{f.close();}
});

test('legacy project configuration is backed up and disabled without rewriting comments or unrelated settings',()=>{
  const f=fixture();try {
    const before=`# User configuration\nmodel = "keep-model"\n[mcp_servers.workspace_workbench]\ncommand = "node"\nargs = [${JSON.stringify(f.stdio.args[0])}]\nenabled = true # keep this comment\n[mcp_servers.workspace_workbench.env]\nWORKBENCH_PROJECT_CONFIG = ${JSON.stringify(f.project.configPath)}\nCUSTOM = "keep"\n[mcp_servers.notes]\ncommand = "notes"\n`;
    writeFileSync(f.path,before,{mode:0o640});const preview=migrateLegacyProjectMcp(f.project,f.root,{dryRun:true});assert.equal(preview.length,1);assert.equal(readFileSync(f.path,'utf8'),before);
    const result=migrateLegacyProjectMcp(f.project,f.root);
    assert.equal(result.length,1);assert.deepEqual(result[0].disabled,['workspace_workbench']);
    assert.equal(readFileSync(result[0].backup,'utf8'),before);assert.equal(statSync(result[0].backup).mode&0o777,0o600);
    assert.equal(readFileSync(f.path,'utf8'),before.replace('enabled = true','enabled = false'));
    assert.equal(statSync(f.path).mode&0o777,0o640);assert.deepEqual(migrateLegacyProjectMcp(f.project,f.root),[]);
  }finally{f.close();}
});

test('quoted aliases migrate once while same-name unrelated servers and other projects remain configured',()=>{
  const f=fixture();try {
    const before=`[mcp_servers."legacy.with.dots"]\ncommand = "node"\nargs = [${JSON.stringify(f.stdio.args[0])}]\n[mcp_servers.workspace_workbench]\ncommand = "unrelated-server"\n[mcp_servers.other_project]\ncommand = "node"\nargs = [${JSON.stringify(f.stdio.args[0])}]\n[mcp_servers.other_project.env]\nWORKBENCH_PROJECT_CONFIG = "/other/project.json"\n`;
    writeFileSync(f.path,before);const result=migrateLegacyProjectMcp(f.project,f.root),after=parse(readFileSync(f.path,'utf8')) as any;
    assert.deepEqual(result[0].disabled,['legacy.with.dots']);assert.equal(after.mcp_servers['legacy.with.dots'].enabled,false);
    assert.deepEqual({...after.mcp_servers.workspace_workbench},{command:'unrelated-server'});assert.equal(after.mcp_servers.other_project.enabled,undefined);
    assert.doesNotMatch(readFileSync(f.path,'utf8'),/private-session/);
  }finally{f.close();}
});

test('symlink and malformed configurations remain untouched instead of silently losing user configuration',()=>{
  const f=fixture();try {
    const outside=join(f.root,'outside.toml');writeFileSync(outside,'original');symlinkSync(outside,f.path);
    assert.throws(()=>migrateLegacyProjectMcp(f.project,f.root),/config_unavailable/);assert.equal(readFileSync(outside,'utf8'),'original');
    rmSync(f.path);writeFileSync(f.path,'broken = [');assert.throws(()=>migrateLegacyProjectMcp(f.project,f.root));assert.equal(readFileSync(f.path,'utf8'),'broken = [');
  }finally{f.close();}
});
