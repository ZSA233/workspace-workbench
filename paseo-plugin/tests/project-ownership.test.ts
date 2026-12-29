import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { PluginServerContext } from '@getpaseo/plugin/server';
import { panelProjects, resolveProject, withProject } from '../server/projects.ts';
import { registerAgentIntegration } from '../server/agent-integration.ts';
import { liveAgentIdentity } from '../server/agent-identity.ts';
import { readState, writeState } from '../server/session-state.ts';
import { handleWorkspaceAddRepositories, handleWorkspaceCreate, handleWorkspaceOperationStatus } from '../server/workspace-operations.ts';
import { overviewProject } from '../client/workbench-overview.ts';

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ww-directory-')));
  const registry = join(root, 'registry.json');
  const previous = process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;
  const config = process.env.WORKSPACE_WORKBENCH_CONFIG;
  delete process.env.WORKSPACE_WORKBENCH_CONFIG;
  process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY = registry;
  t.after(() => {
    if (previous === undefined) delete process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;
    else process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY = previous;
    if (config !== undefined) process.env.WORKSPACE_WORKBENCH_CONFIG = config;
    rmSync(root, { recursive: true, force: true });
  });
  const area = join(root, 'team/service'), other = join(root, 'team/research');
  const tree = join(root, 'managed/one/repo'), remote = join(root, 'other/tools');
  const disabled = join(root, 'disabled');
  for (const dir of [area, other, tree, remote, disabled]) mkdirSync(dir, {recursive:true});
  const make = (dir: string, settings: object) => {
    const path = join(dir, '.workspace-workbench/project.json');
    mkdirSync(dirname(path), {recursive:true});
    writeFileSync(path, JSON.stringify({sourceRoot:'..',workspaceRoot:'.',stateRoot:'state', ...settings}));
    return path;
  };
  const projectConfig = make(area, {sourceRoot:root, treesRoot:join(root,'managed'),
    repositories:[{path:area}, {path:'other/tools'}, {path:disabled, enabled:false}]});
  const register = (...configs:string[]) => writeFileSync(registry,JSON.stringify({configs}));
  register(projectConfig);
  return {root, area, other, tree, remote, disabled, projectConfig, make, register};
}

test('a shared source base never claims its siblings; project and linked repository ownership stay distinct', t => {
  const f = fixture(t);
  for (const directory of [f.root, f.other, f.disabled]) {
    assert.deepEqual(panelProjects(directory), []);
    assert.throws(() => resolveProject({directory}), /project_not_registered/);
  }
  const alias = join(f.root, 'alias');
  symlinkSync(f.remote, alias);
  for (const directory of [f.area, f.tree, f.remote, alias]) {
    const result = panelProjects(directory);
    assert.equal(overviewProject(result, directory)?.configPath, f.projectConfig);
    assert.equal(overviewProject(result, f.other), undefined);
    assert.equal(resolveProject({directory}).configPath, f.projectConfig);
  }
  const own = f.make(dirname(f.remote), {});
  const nested = f.make(join(f.area, 'nested'), {});
  for (const configs of [[own, f.projectConfig], [f.projectConfig, own]]) {
    f.register(...configs);
    assert.equal(resolveProject({directory: f.remote}).configPath, own);
    assert.equal(resolveProject({directory: join(f.area, 'nested')}).configPath, nested);
    assert.equal(panelProjects().length, 2);
    assert.equal(resolveProject({projectConfig:f.projectConfig}).sourceRoot, f.root);
  }
  rmSync(own); // A local config is discovered independently of the global registry.
  const conflicting = f.make(join(f.root,'another'), {sourceRoot:f.root, repositories:[{path:f.remote}]});
  f.register(f.projectConfig, conflicting);
  assert.deepEqual(panelProjects(f.remote), []);
  assert.throws(() => resolveProject({directory:f.remote}), /project_not_registered/);
});

test('unrelated sessions receive no project, and a stale interactive binding cannot dispatch Git operations', async t => {
  const {other:cwd, projectConfig} = fixture(t);
  const hooks = new Map<string, (input: any) => Promise<any>>();
  const server = { before: (name:string, fn:any) => {hooks.set(name,fn);return () => {};}, handle() {}, on:() => () => {} };
  t.after(registerAgentIntegration(server as unknown as PluginServerContext));
  const create = {config:{cwd,provider:'codex'}};
  assert.deepEqual(await hooks.get('agent.create')!({request:create}), create);
  const token = 'old', agentId = 'fixture';
  const open = {agentId, cwd, purpose:'interactive', mcpServers:{}};
  assert.deepEqual(await hooks.get('agent.session_open')!({request:open}), open);
  await withProject({projectConfig}, async () => {
    writeState('context:old', {agentId, cwd});
    writeState('session:fixture', {token});
    const unrelated = {type:'http',url:'http://127.0.0.1:2/mcp'};
    const old = {...unrelated,headers:{'X-Workbench-Project':projectConfig,'X-Workbench-Gateway-Key':'fixture'}};
    const request = {...open,mcpServers:{old,unrelated},env:{CUSTOM:'kept',WORKBENCH_PROJECT_CONFIG:projectConfig,WORKBENCH_AGENT_TOKEN:token}};
    const resumed = await hooks.get('agent.session_open')!({request});
    assert.deepEqual(resumed.env, {CUSTOM:'kept'});
    assert.deepEqual(resumed.mcpServers, {unrelated});
    const api = {agents:{ref:()=>({refresh:async()=>({agent:{id:agentId,cwd}})})}};
    assert.equal(await liveAgentIdentity(token, api as any), null);
    const input = {projectConfig,token,baseRefs:{}};
    const results = await Promise.all([
      handleWorkspaceCreate({...input,name:'must-not-create'}),
      handleWorkspaceAddRepositories({...input,workspaceId:'fixture',repositories:['fixture']}),
      handleWorkspaceOperationStatus({...input,operationId:'fixture'}),
    ]);
    for (const result of results) {
      assert.ok('error' in result);
      assert.equal(result.error?.code,'session_project_mismatch');
    }
    assert.deepEqual(readState('session:fixture'), {token}, 'preserve history');
  });
});

test('setup, session usage and topic targets do not include a sibling of a cross-directory project', async t => {
  const {scanProject} = await import('../server/setup.ts');
  const {catalog} = await import('../server/usage/catalog.ts');
  const {assertTopicSession} = await import('../server/topic-targets.ts');
  const f = fixture(t);
  const route = resolveProject({directory:f.area});
  assert.equal((await scanProject(f.root)).configPath, join(f.root,'.workspace-workbench/project.json'));
  assert.equal((await scanProject(f.other)).configExists, false);
  const roots = async () => (await catalog()).roots.map(w => w.root);
  assert.deepEqual(await roots(), [f.area, f.remote]);
  const agent = {id:'other',cwd:f.other,workspaceId:'host'};
  const context = {paseo:{agents:{ref:()=>({refresh:async()=>({agent})})}}};
  const check = () => assertTopicSession(route, context as any, {agentId:agent.id,cwd:agent.cwd,hostWorkspaceId:'host'});
  await assert.rejects(check(), /topic_target_changed/);
  agent.cwd = f.remote;
  assert.equal((await check()).agent.id, agent.id);
  const own = f.make(dirname(f.remote), {});
  f.register(f.projectConfig, own);
  await assert.rejects(check(), /topic_target_changed/);
  assert.deepEqual(await roots(), [f.area, dirname(f.remote)]);
});
