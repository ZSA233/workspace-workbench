import type { PaseoApi } from '@getpaseo/client';
import type { SkillCall } from '../../shared/workspace-skills.ts';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import {
  parseCatalog, communicationsSkillsRpc, communicationsSkillSelections, communicationsSkillVersion,
} from '../../shared/communications-skills.ts';
import { RemoteInstallation } from './communications-installation.ts';
import { manageWrite, SkillWrites } from './communications-writes.ts';
import { communicationsSkillPath, skillGrant } from './communications-contract.ts';
import type { ServiceConnection } from '../../shared/extensions.ts';
import { CommunicationsPackages } from './communications-packages.ts';
import { liveAgentIdentity, type AgentIdentity } from '../agent-identity.ts';
import { actualPlanningState } from '../session-planning.ts';
import { projectSkillTarget } from './project.ts';
import type { WorkbenchExtensions } from '../extensions.ts';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from '../io/fs.ts';
import { resolveProject, withProject, type ProjectRoute } from '../projects.ts';
import { digest, readState, writeState } from '../session-state.ts';

const grantRecord = skillGrant.pick({ installationId: true, revision: true, authorityDigest: true });
const installationState = communicationsSkillSelections.extend({
  grants: z.record(z.string(), grantRecord).default({}),
});
const changingInstallations = new Set<string>();

export async function manageCommunicationsSkills(
  input: z.infer<typeof communicationsSkillsRpc.input>,
  extensions: WorkbenchExtensions,
): Promise<z.infer<typeof communicationsSkillsRpc.output>> {
  const route = resolveProject(input);
  const settings = await extensions.connection(route.configPath, 'project-communications', 'read');
  if (settings.revision !== input.connectionRevision) throw Error('project_connection_changed');
  const { file, packages, selections, consumerId } = communicationsScope(route, settings.connection);
  const status = (value = selections()) => ({ revision: value.revision, items: value.items.map(item => ({
    ...item, installed: Boolean(value.grants[item.id] && packages.ready(item.id, item.version)),
  })) });

  const connect = () => extensions.skillConnection(route.configPath, settings.skillRevision ?? settings.revision);
  if (input.action === 'activity') {
    return withProject(input, () => {
      const activity = Object.values(selections().grants).flatMap(grant =>
        new SkillWrites(consumerId,grant.installationId).recent());
      return {activity:activity.sort((a,b)=>Number(a.completed)-Number(b.completed) || b.updatedAt-a.updatedAt)};
    });
  }
  if (input.action === 'receipt' || input.action === 'review') {
    const grant = selections().grants[input.id];
    if (!grant) throw Error('skill_installation_unavailable');
    const source = await connect();
    const current = () => {
      source.current();
      const live = selections(), item = live.items.find(item=>item.id===input.id);
      if (live.grants[input.id]?.installationId !== grant.installationId ||
          live.grants[input.id]?.revision !== grant.revision) throw Error('skill_authorization_changed');
      if (input.action === 'review' && (!item || !packages.ready(item.id,item.version) ||
          changingInstallations.has(file))) throw Error('skill_authorization_changed');
    };
    return withProject(input, () => manageWrite({...source,current,consumerId,skillId:input.id,grant},
      input.requestId,input.action === 'review' ? input.review : undefined));
  }
  if (input.action === 'list') {
    try {
      const source = await connect();
      const parsed = parseCatalog(await source.connection.archive('agent/skills'));
      const state = selections(), local = status(state), health = [];
      for (let i=0; i<local.items.length; i+=4) {
        health.push(...await Promise.all(local.items.slice(i,i+4).map(item => item.installed
          ? new RemoteInstallation(source,consumerId,item.id).health(item.version,state.grants[item.id])
          : {id:item.id,state:'damaged' as const})));
      }
      source.current();
      return { ...parsed, selections:local, health };
    } catch (error) {
      if (error instanceof Error && error.message === 'project_connection_changed') throw error;
      return { catalogUnavailable: true, selections: status() };
    }
  }

  const detail = async (id: string, version: string) => {
    const source = await connect();
    const path = communicationsSkillPath(id) + '/versions/' + encodeURIComponent(version);
    const item = communicationsSkillVersion.parse(await source.connection.archive(path));
    source.current();
    if (item.id !== id || item.version !== version) throw Error('skill_version_mismatch');
    return { item, source };
  };
  if (input.action === 'detail') {
    const result = await detail(input.id, input.version);
    if (!result.item.enabled || !result.item.available) return {detail:result.item};
    try {
      const preview = await new RemoteInstallation(result.source,consumerId,input.id).preview(input.version);
      const tools = new Set(preview.tools.map(tool=>tool.id));
      if (tools.size !== result.item.toolIds.length || result.item.toolIds.some(id=>!tools.has(id))) throw Error('skill_preview_mismatch');
      return {detail:result.item,preview};
    } catch (error) {
      result.source.current();
      return {detail:result.item,previewError:error instanceof Error && /^[a-z_]+$/.test(error.message)
        ? error.message : 'skill_preview_unavailable'};
    }
  }

  if (changingInstallations.has(file)) throw Error('skill_installation_busy');
  changingInstallations.add(file);
  try {
    const current = selections();
    if (current.revision !== input.revision) throw Error('skill_selection_changed');
    const previous = current.items.find(item => item.id === input.id);
    const candidate = input.action === 'select' ? await detail(input.id, input.version) : null;
    candidate?.source.current();
    const chosen = candidate?.item;
    if (chosen && (!chosen.enabled || !chosen.available)) throw Error('skill_version_unavailable');
    if (!chosen && !previous) return { selections: status(current) };
    const items = current.items.filter(item => item.id !== input.id);
    if (chosen) items.push({ id: chosen.id, version: chosen.version, name: chosen.name });
    const next = installationState.parse({ ...current, revision: current.revision + 1, items });
    const source = candidate?.source ?? await connect();
    const remote = new RemoteInstallation(source,consumerId,input.id);
    const grant = await remote.configure(chosen?.version || previous!.version,
      input.action === 'select' ? input : undefined);
    if (!chosen) packages.disable(input.id);
    if (grant) next.grants = { ...next.grants, [input.id]: grantRecord.parse(grant) };
    source.current();
    if (chosen && (!packages.ready(chosen.id, chosen.version) || current.grants[input.id]?.revision !== grant?.revision)) packages.install(chosen);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const temporary = file + '.' + randomUUID();
    writeFileSync(temporary, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
    renameSync(temporary, file);
    return { selections: status(next) };
  } finally { changingInstallations.delete(file); }

}

function communicationsScope(route: ProjectRoute, connection: ServiceConnection) {
  const key = digest([connection.endpoint.replace(/\/$/, ''), connection.projectId]);
  const file = join(route.stateRoot, 'workspace-skills', 'communications-' + key + '.json');
  return {
    file, consumerId: 'workbench:' + digest([route.configPath, key]), packages: new CommunicationsPackages(route, key),
    selections: () => existsSync(file)
      ? installationState.parse(JSON.parse(readFileSync(file, 'utf8')))
      : { revision: 0, items: [], grants: {} as Record<string, z.infer<typeof grantRecord>> },
  };
}

type OpenedCommunicationsSkill = {
  id: string; version: string; installationRevision: number; connectionRevision: number; instanceKey: string;
};

const sessionKey = (agentId: string) => 'communications-skill-session:' + agentId;

export async function bindCommunicationsSkills(
  route: ProjectRoute, cwd: string, agentId: string, extensions: WorkbenchExtensions,
): Promise<string[]> {
  writeState(sessionKey(agentId), {});
  const settings = await extensions.connection(route.configPath, 'project-communications', 'read');
  if (!settings.hasToken) return [];
  const { packages, selections } = communicationsScope(route, settings.connection);
  if (!selections().items.length) return [];
  const target = await projectSkillTarget(route, cwd);
  if (!target) return [];
  const opened: Record<string, OpenedCommunicationsSkill> = {};
  const paths = [];
  const state = selections();
  for (const item of state.items) {
    if (!Object.hasOwn(state.grants, item.id)) continue;
    const row = packages.ready(item.id, item.version);
    if (!row) continue;
    opened[row.packageId] = { id: item.id, version: item.version, installationRevision: row.revision,
      connectionRevision: settings.skillRevision ?? settings.revision, instanceKey: target.instanceKey };
    paths.push(join(packages.location(item.id), 'SKILL.md'));
  }
  writeState(sessionKey(agentId), opened);
  return paths;
}

export function withCommunicationsSkill<T>(
  input: SkillCall,
  api: PaseoApi,
  extensions: WorkbenchExtensions,
  run: (authority: Awaited<ReturnType<typeof communicationsSkillAuthority>>) => Promise<T>,
) {
  return withProject(input, async () => run(await communicationsSkillAuthority(input, api, extensions)));
}

async function communicationsSkillAuthority(input: SkillCall, api: PaseoApi, extensions: WorkbenchExtensions) {
  const route = resolveProject(input);
  if (!/^communications-[a-f0-9]{32}$/.test(input.packageId)) throw Error('skill_package_unavailable');
  const identity = await liveAgentIdentity(input.token, api);
  if (!identity || identity.cwd !== input.cwd) throw Error('skill_session_access_denied');
  const target = await projectSkillTarget(route, identity.cwd);
  if (!target) throw Error('skill_target_unavailable');
  const settings = await extensions.connection(route.configPath, 'project-communications', 'read');
  const { packages, selections, consumerId } = communicationsScope(route, settings.connection);
  const opened = readState<Record<string, OpenedCommunicationsSkill>>(sessionKey(identity.agentId))?.[input.packageId];
  if (!opened || opened.connectionRevision !== (settings.skillRevision ?? settings.revision) || opened.instanceKey !== target.instanceKey) {
    throw Error('skill_session_reopen_required');
  }
  const grant = selections().grants[opened.id];
  if (!grant?.installationId) throw Error('skill_installation_unavailable');
  const current = () => {
    const live = readState<AgentIdentity>(`context:${input.token}`);
    const session = readState<{token: string}>(`session:${identity.agentId}`);
    if (!live || live.revoked || live.agentId !== identity.agentId || live.cwd !== input.cwd || session?.token !== input.token) {
      throw Error('skill_session_revoked');
    }
    const sessionBinding = readState<Record<string, OpenedCommunicationsSkill>>(sessionKey(identity.agentId))?.[input.packageId];
    if (!sessionBinding || digest(sessionBinding) !== digest(opened)) throw Error('skill_session_reopen_required');
    const state = selections();
    const selection = state.items.find(item => item.id === opened.id);
    if (state.grants[opened.id]?.revision !== grant.revision) throw Error('skill_authorization_changed');
    const row = packages.ready(opened.id, opened.version);
    if (selection?.version !== opened.version || row?.packageId !== input.packageId || row.revision !== opened.installationRevision) {
      throw Error('skill_authorization_changed');
    }
  };
  const source = await extensions.skillConnection(route.configPath,settings.skillRevision ?? settings.revision);
  const recheck = () => { current(); source.current(); };
  recheck();
  const beforeWrite = async () => {
    const liveTarget = await projectSkillTarget(route, identity.cwd);
    if (liveTarget?.instanceKey !== opened.instanceKey) throw Error('skill_target_unavailable');
    const agent = (await api.agents.ref(identity.agentId).refresh())?.agent;
    if (!agent || agent.archivedAt || agent.cwd !== identity.cwd) throw Error('skill_session_revoked');
    if (actualPlanningState(agent) !== 'execute') throw Error('skill_access_requires_execution_mode');
    recheck();
  };
  return { connection: source.connection, current: recheck, beforeWrite,
    consumerId, grant, sessionId: identity.agentId, skillId: opened.id, version: opened.version,
    owner: digest([route.configPath, input.token, input.packageId, opened]),
  };
}
