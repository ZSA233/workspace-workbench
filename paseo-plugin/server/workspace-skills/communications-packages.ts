import { join } from 'node:path';
import type { ProjectRoute } from '../projects.ts';
import { digest } from '../session-state.ts';
import { SkillInstallations } from './installations.ts';
import { hostSkillCaller } from './packages.ts';
import { ProjectSkills } from './project.ts';

type Definition = { id: string; version: string; name: string; description?: string | null; instructions: string };

export class CommunicationsPackages {
  readonly area: string;
  private readonly store: SkillInstallations;

  private readonly route: ProjectRoute;
  private readonly connectionKey: string;

  constructor(route: ProjectRoute, connectionKey: string) {
    this.route = route;
    this.connectionKey = connectionKey;
    this.area = new ProjectSkills(route).area;
    this.store = new SkillInstallations(route.stateRoot);
  }

  packageId(skillId: string) {
    return 'communications-' + digest([this.route.configPath, this.connectionKey, skillId]).slice(0, 32);
  }

  location(skillId: string) { return this.store.location(this.area, this.packageId(skillId)); }

  install(definition: Definition) {
    const id = this.packageId(definition.id);
    const old = this.store.read(this.area, id);
    if (old && old.inheritedFrom !== this.route.configPath) throw Error('skill_user_file_conflict');
    const owner = 'project:' + digest(this.route.configPath);
    const call = join(this.location(definition.id), 'scripts', 'call.mjs');
    const description = definition.description?.trim() || definition.name;
    const instructions = [
      '---', 'name: ' + id, 'description: ' + JSON.stringify(description), '---',
      '', '# ' + definition.name, '', definition.instructions, '',
      'Use the Workbench host caller at ' + JSON.stringify(call) + ' from the current session working directory.',
      'Pass a JSON object as its first argument or via stdin.',
      'Resolve the available tool schemas and resources with ' + JSON.stringify({ packageId: id, action: 'central.resolve' }) + '.',
      'Include the same packageId on every call. Invoke only a resolved tool using action central.invoke and input {toolId, arguments, requestId}.',
      'Use the tool effect and the user request to choose an action. For an explicit write use a permitted write tool. Use draft tools only when a draft is requested. If the requested effect is unavailable, explain the limitation.',
      'Draft decisions belong to the user in Workbench > 工具与技能 > Skills > 写入与草稿. Never publish or discard a draft through the model.',
      'For an uncertain write, call central.receipt with input {requestId} using the original requestId. If blocked by skill_write_pending, use the requestId in that error. A received draft still requires review.',
      '',
    ].join('\n');
    const row = this.store.install({
      cwd: this.area, workspaceId: owner, instanceKey: owner, workspaceName: this.route.displayName,
      inheritedFrom: this.route.configPath,
    }, id, old?.revision, {
      id, name: definition.name, version: definition.version,
      files: { 'SKILL.md': Buffer.from(instructions), 'scripts/call.mjs': hostSkillCaller() },
    });
    return row;
  }

  ready(skillId: string, version: string) {
    const row = this.store.read(this.area, this.packageId(skillId));
    if (row?.enabled && row.inheritedFrom === this.route.configPath && row.version === version && this.store.integrity(row) === 'intact') return row;
  }

  disable(skillId: string) {
    const row = this.store.read(this.area, this.packageId(skillId));
    if (row?.inheritedFrom === this.route.configPath) this.store.disable(this.area, row.packageId, row.revision);
  }
}
