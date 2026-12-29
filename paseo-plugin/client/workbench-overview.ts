import { z } from 'zod';
import type { ProjectInfo } from '../shared/projects.ts';
import { observerSettings, type ObserverSettingsValues } from '../shared/settings.ts';
import { readWorkspaceUsage } from '../shared/workspace-usage.ts';
import type { ObserverResponse } from '../shared/observer.ts';
import { savedWorkspaceSelection, sessionSelectionKey } from './session-navigation.ts';
import { projectPreferenceScopeKey } from './panel/scope.ts';

export type OverviewField = 'repositories' | 'purpose' | 'branch';
export const defaultOverviewFields: OverviewField[] = ['repositories', 'purpose'];
const row = z.object({ id: z.string().min(1), displayName: z.string().optional(), state: z.string(),
  repositoryCount: z.number().int().nonnegative(), currentRef: z.string().nullable().optional(), usage: z.unknown().optional(),
  instanceKey: z.string().optional() });
export type OverviewWorkspace = z.infer<typeof row>;
export type Overview = { project: ProjectInfo; workspace?: OverviewWorkspace; fields: OverviewField[]; tests: boolean };

const comparable = (path: string) => {
  const value = path.replaceAll('\\', '/').replace(/\/+$/, '') || '/';
  return value.startsWith('/private/') ? value.slice(8) : value;
};
export function overviewProject(projects: ProjectInfo[], directory: string): ProjectInfo | undefined {
  if (!directory) return;
  if (projects.some(project => project.matchedDirectory !== undefined)) {
    return projects.length === 1 && projects[0].matchedDirectory === directory ? projects[0] : undefined;
  }
  // Older plugin servers returned the full registry without a directory match.
  const path = comparable(directory);
  const matches = projects.flatMap(project => {
    const roots = [project.sourceRoot, project.workspaceRoot].filter(Boolean).map(comparable)
      .filter(root => path === root || path.startsWith(root === '/' ? root : root + '/'));
    return roots.length ? [{ project, length: Math.max(...roots.map(root => root.length)) }] : [];
  }).sort((a, b) => b.length - a.length);
  if (matches[0] && (!matches[1] || matches[0].length > matches[1].length)) return matches[0].project;
}

export function overviewRows(response: ObserverResponse): OverviewWorkspace[] {
  if (!response.ok) throw Error('overview_unavailable');
  const result = z.object({ workspaces: z.array(row) }).parse(response.result);
  return result.workspaces.filter(workspace => workspace.state !== 'removed');
}
export function overviewSelection(values: ObserverSettingsValues, host: string, workspaceId: string, project: ProjectInfo, rows: OverviewWorkspace[]) {
  const saved = savedWorkspaceSelection(values.selectedWorkspaceByPaseoWorkspace,
    sessionSelectionKey(host, project.configPath, workspaceId), projectPreferenceScopeKey(project.configPath, workspaceId));
  return rows.find(workspace => workspace.id === saved);
}
export function overviewUsage(workspace: OverviewWorkspace) { return readWorkspaceUsage(workspace.usage); }

/** Merge only display fields into the latest revision, including future/history keys. */
export async function saveOverviewFields(io: { read(): Promise<any>; write(input: any): Promise<any> }, fields: OverviewField[]) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await io.read();
    if (current.status !== 'ready') throw Error('settings_unavailable');
    const values = observerSettings.schema.parse(current.values);
    const result = await io.write({ revision: current.revision, values: { ...values, overviewFields: fields } });
    if (result.status === 'saved') return;
    if (result.status !== 'conflict') throw Error('settings_unavailable');
  }
  throw Error('settings_conflict');
}
