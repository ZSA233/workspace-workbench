import { aggregateProduction, hasWorkingChanges, type OrganizerTarget, type ProductionState, type WorkspaceAnalysis } from './organizer.ts';
import { isIntegrationCarrier, readWorkspaceUsage } from './workspace-usage.ts';

/** Session association is a display relationship, not an assertion that a TEST
 * carrier's entire history is another requirement. Only explicit instance refs
 * resolve a carrier to requirements. Legacy rows keep their original behavior. */
export function requirementScope(all: Record<string, WorkspaceAnalysis>, linkedKeys: string[]) {
  const reads = new Map<string, WorkspaceAnalysis>(), models = new Map<string, WorkspaceAnalysis>();
  const carriers: WorkspaceAnalysis[] = [], issues: string[] = [];
  const visiting = new Set<string>();
  const visit = (key:string) => {
    if(visiting.has(key)){issues.push('需求来源存在循环，请核对用途配置');return;}
    if(reads.has(key))return;
    const row = all[key]; if (!row) { issues.push('关联工作区不可用'); return; }
    visiting.add(key);
    reads.set(key, row);
    const usage = readWorkspaceUsage(row.material.usage);
    const carrier=isIntegrationCarrier(usage);
    if (!carrier) models.set(key, row); else carriers.push(row);
    if (usage?.purpose === 'test-integration' && !usage.requirements.length) issues.push(`${row.material.name}：未指定需求来源`);
    for (const source of usage?.requirements||[]) {
      const requirement = all[source.instanceKey];
      if (!requirement || requirement.retired || requirement.material.sourceAvailable===false || requirement.material.instance !== source.instanceKey || requirement.material.workspaceId !== source.id
        || isIntegrationCarrier(readWorkspaceUsage(requirement.material.usage))) { issues.push(`需求来源不可用：${source.displayName}`); continue; }
      visit(requirement.key);
    }
    const contribution = row.material.contribution;
    if (carrier&&!contribution) issues.push(`${row.material.name}：载体独立改动尚未核对`);
    else if(carrier&&contribution) {
      issues.push(...contribution.issues);
      if (contribution.unattributed.length) issues.push(`${row.material.name}：${contribution.unattributed.length} 个提交待归属`);
    }
    visiting.delete(key);
  };
  for (const key of linkedKeys) visit(key);
  return { readRows: [...reads.values()], modelRows: [...models.values()], carriers, issues: [...new Set(issues)] };
}
export function sessionRequirementState(all: Record<string, WorkspaceAnalysis>, target: Pick<OrganizerTarget, 'workspaceKeys'>): ProductionState {
  const scope = requirementScope(all, target.workspaceKeys);
  const states = scope.modelRows.filter(w => w.material.state !== 'discussion' || w.material.taskBrief || w.material.evidence.some(e => e.kind === 'goal')).map(w =>
    w.retired?.snapshotOnly && w.material.state==='unknown' && w.material.priorDeployment ? 'deployed' : w.material.state);
  if (scope.issues.length) return states.length ? 'pending' : 'unknown';
  return aggregateProduction(states);
}
export const sessionRequirementDirty = (all: Record<string, WorkspaceAnalysis>, target: Pick<OrganizerTarget, 'workspaceKeys'>) => hasWorkingChanges(requirementScope(all, target.workspaceKeys).modelRows);
