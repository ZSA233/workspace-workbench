import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { currentProject } from '../../server/projects.ts';
export { getAgentBinding, allAgentBindings } from '../../server/legacy-session-links.ts';
export function putAgentBinding(binding: Record<string, any>) { const root = currentProject()!.stateRoot; mkdirSync(root, { recursive: true }); const file = join(root, 'agent-bindings.json'), raw = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { schemaVersion: 'workspace.workbench.agent-bindings/v2', bindings: [] }; raw.bindings = raw.bindings.filter((b: any) => b.workspaceId !== binding.workspaceId); raw.bindings.push(binding); writeFileSync(file, JSON.stringify(raw)); }
