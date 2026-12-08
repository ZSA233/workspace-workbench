import { existsSync, readFileSync } from './io/fs.ts';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { currentProject } from './projects.ts';
export type AgentBinding = {
    workspaceId: string;
    agentId: string;
    paseoWorkspaceId: string;
    cwd: string;
    provider: string;
    createdAt: string;
    updatedAt: string;
    status?: string;
    handoffHash?: string;
    handoff?: {
        goal?: string;
        reviewPacket?: {
            requirementUnderstanding?: string;
        };
    };
};
/** Historical associations only. Never write or resume retired workflow data. */
export function allAgentBindings(): AgentBinding[] {
    const project = currentProject(), path = project ? join(project.stateRoot, 'agent-bindings.json') : resolve(process.env.WORKSPACE_WORKBENCH_AGENT_BINDINGS || join(homedir(), '.config', 'workspace-workbench', 'agent-bindings.json'));
    if (!existsSync(path))
        return [];
    try {
        const value = JSON.parse(readFileSync(path, 'utf8'));
        if (!['workspace.workbench.agent-bindings/v1', 'workspace.workbench.agent-bindings/v2'].includes(value.schemaVersion) || !Array.isArray(value.bindings))
            throw Error();
        return value.bindings.filter((b: any) => b && ['workspaceId', 'agentId', 'paseoWorkspaceId', 'cwd', 'provider', 'createdAt', 'updatedAt'].every(k => typeof b[k] === 'string'));
    }
    catch {
        throw Error('agent_bindings_unreadable');
    }
}
export function getAgentBinding(workspaceId: string) { return allAgentBindings().find(b => b.workspaceId === workspaceId) || null; }
