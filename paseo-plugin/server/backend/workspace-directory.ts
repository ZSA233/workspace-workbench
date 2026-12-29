import { workspaceInstanceKey } from '../../shared/workspace-lineage.ts';
import { workspaceCreator } from '../../shared/workspace-creator.ts';
import { readWorkspaceUsage } from '../../shared/workspace-usage.ts';
import { basename, dirname, join } from "node:path";
import { type Config } from "./config.ts";
import { childPath, commitGitlinks } from "./gitlinks.ts";
import { RecordCatalog } from './record-catalog.ts';
import { fileBrowserSettingsPath, mainFileDirectory } from './file-browser.ts';
import { displayRecordPaths, filesystemRecordPaths } from './record-paths.ts';
import { inside, issue, WorkbenchError, type Json } from "./storage.ts";
import type { WorkspaceCatalog } from './workspace-catalog.ts';
import type { WorkspaceInfrastructure } from './workspace-infrastructure.ts';
import type { WorkspaceRecords } from './workspace-records.ts';
type Dependencies = {
    files: Pick<WorkspaceInfrastructure["files"], "existsSync" | "readdirSync">;
    Git: WorkspaceInfrastructure["Git"];
    catalog: Pick<WorkspaceCatalog, "mainSelectionPath" | "linkedSelectionPath" | "mainRepositories" | "linkedSelection" | "linkedWorkspace">;
    records: Pick<WorkspaceRecords, "validateRecord" | "invalidRecord" | "read" | "recordPath">;
    config: () => Config;
};
export class WorkspaceDirectory {
    private deps: Dependencies;
    constructor(deps: Dependencies) { this.deps = deps; }
    capabilities() {
        const c = this.deps.config();
        return {
            observe: true,
            create: c.managementEnabled && c.repositories.some(repo => repo.enabled),
            lineage: c.managementEnabled,
            prepare: c.managementEnabled && !!c.toolchain,
            agent: false,
            cleanup: c.managementEnabled,
            remove: c.managementEnabled,
            restore: c.managementEnabled,
            permanentDelete: c.managementEnabled,
        };
    }
    async previewGitlink(params: Json): Promise<Json> {
        const source = this.get(String(params.sourceWorkspaceId || ""));
        if (source.kind !== "linked-live")
            throw new WorkbenchError("source_workspace_invalid", "Gitlink source is not selected");
        const root = source.sourceRoot, git = new this.deps.Git(root, this.deps.config().gitTimeout);
        const ref = String(params.rootBaseRef || "HEAD"), rootSha = await git.commit(ref);
        const links = await commitGitlinks(root, rootSha, this.deps.config().gitTimeout);
        const entries: Json[] = [];
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(4, links.length) }, async () => {
            while (next < links.length) {
                const link = links[next++], path = childPath(root, link.path);
                let problem: string | null = null;
                try {
                    if (!this.deps.files.existsSync(path))
                        problem = "repository_missing";
                    else {
                        const child = new this.deps.Git(path, this.deps.config().gitTimeout);
                        if (await child.root() !== path || await child.commit(link.sha) !== link.sha)
                            problem = "repository_invalid";
                    }
                }
                catch (error) {
                    problem = issue(error).code;
                }
                entries.push({ path: link.path, pinnedSha: link.sha, ...(problem ? { issue: problem } : {}) });
            }
        }));
        return { sourceWorkspaceId: source.id, rootBaseRef: ref, rootSha,
            links: entries.sort((a, b) => String(a.path).localeCompare(String(b.path))) };
    }
    private recordCatalog = new RecordCatalog();
    private recordValidationMs = 0;
    recordReadHealth() { return { ...this.recordCatalog.health(), validationMs: this.recordValidationMs }; }
    // Check the cached record index for new creators, but validate and transfer
    // only candidates and the exact requirement instances they reference.
    async titleAssociations(input: Json) {
        const ids = new Set<string>(input.workspaceIds), keys = new Set<string>(input.instanceKeys);
        const agents = new Set<string>(input.agentIds);
        const entries = await this.recordCatalog.read(this.deps.config().recordsRoot);
        // File identity matters even for a malformed, pending, or replacement
        // record. None of those is positive evidence of a missing record.
        const missing = new Set<string>(Array.isArray(input.historyIds) ? input.historyIds : []);
        const candidates = new Map<string, typeof entries[number]>();
        const pending = new Set<string>();
        for (const entry of entries) {
            if (missing.size) missing.delete(basename(entry.path, '.json'));
            const row = entry.value;
            if (!row || typeof row.id !== 'string' || entry.path !== join(this.deps.config().recordsRoot, row.id + '.json')) continue;
            const key = workspaceInstanceKey(row as any);
            candidates.set(key, entry);
            const creator = workspaceCreator(row.creator);
            if (keys.has(key) || ids.has(row.id) || (creator && agents.has(creator.agentId))) pending.add(key);
        }
        const rows: Json[] = [];
        for (const key of pending) {
            const entry = candidates.get(key);
            if (!entry?.value) continue;
            const row = this.deps.records.validateRecord(entry.path, entry.value, displayRecordPaths);
            if (!row || row.managed === false || ['record_invalid','deletion_pending'].includes(row.state)) continue;
            // A retired record is history for an already verified instance only.
            if (row.state === 'removed' && !keys.has(key)) continue;
            rows.push(row);
            for (const ref of readWorkspaceUsage(row.usage)?.requirements || []) {
                if (candidates.get(ref.instanceKey)?.value?.id === ref.id) pending.add(ref.instanceKey);
            }
        }
        rows.sort((a,b)=>String(b.updatedAt||b.createdAt||'').localeCompare(String(a.updatedAt||a.createdAt||'')));
        const workspaces=rows.map(row=>({
            id:row.id, instanceKey:workspaceInstanceKey(row as any), managed:true, state:row.state||'active',
            displayName:row.displayName||row.id, createdAt:row.createdAt, updatedAt:row.updatedAt, creator:workspaceCreator(row.creator),
            usage:row.usage, taskBrief:row.taskBrief, repositoryCount:row.repositories.length,
        }));
        return {workspaces,missingHistoryIds:[...missing]};
    }
    async roster(): Promise<Json[]> {
        const browserSettingsPath = fileBrowserSettingsPath(this.deps.config());
        const rows = await this.recordCatalog.read(this.deps.config().recordsRoot, [this.deps.catalog.mainSelectionPath(), this.deps.catalog.linkedSelectionPath(), browserSettingsPath]);
        const start = performance.now();
        try {
            const selections = new Map(rows.map(row => [row.path, row.value]));
            const records = rows.filter(row => dirname(row.path) === this.deps.config().recordsRoot);
            return this.assembleList(records.map(({ path, value }) => value && this.deps.records.validateRecord(path, value, displayRecordPaths) || this.deps.records.invalidRecord(path)), {
                main: selections.get(this.deps.catalog.mainSelectionPath()) || null, linked: selections.get(this.deps.catalog.linkedSelectionPath()) || null,
                fileBrowser: selections.get(browserSettingsPath) || null,
            }, displayRecordPaths);
        }
        finally {
            this.recordValidationMs = performance.now() - start;
        }
    }
    mainWorkspace(snapshot?: Json | null, paths = filesystemRecordPaths, fileBrowserSnapshot?: Json | null): Json {
        const c = this.deps.config();
        return {
            id: "main",
            displayName: c.mainWorkspaceName,
            kind: "live",
            managed: false,
            description: "Current source checkouts",
            state: "active",
            sourceRoot: c.sourceRoot,
            treePath: c.sourceRoot,
            fileRoot: mainFileDirectory(c, fileBrowserSnapshot, paths.canonical),
            repositories: this.deps.catalog.mainRepositories(snapshot, paths),
            createdAt: null,
            updatedAt: null,
        };
    }
    list(): Json[] {
        return this.assembleList(this.deps.files.readdirSync(this.deps.config().recordsRoot).filter(path => path.endsWith('.json')).map(name => {
            const path = join(this.deps.config().recordsRoot, name);
            return this.deps.records.read(path) || this.deps.records.invalidRecord(path);
        }));
    }
    assembleList(records: Json[], snapshots?: {
        main: Json | null;
        linked: Json | null;
        fileBrowser: Json | null;
    }, paths = filesystemRecordPaths): Json[] {
        const main = this.mainWorkspace(snapshots?.main, paths, snapshots?.fileBrowser);
        records.sort((a, b) => String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || "")));
        const linked = this.deps.catalog.linkedSelection(snapshots?.linked, paths).roots.map((entry: Json) => this.deps.catalog.linkedWorkspace(entry, paths));
        return [main, ...linked, ...records];
    }
    get(id: string): Json {
        if (id === "main")
            return this.mainWorkspace();
        if (id.startsWith("linked-")) {
            const linked = this.deps.catalog.linkedSelection().roots.map((entry: Json) => this.deps.catalog.linkedWorkspace(entry)).find((item: Json) => item.id === id);
            if (linked)
                return linked;
        }
        const path = this.deps.records.recordPath(id), value = this.deps.records.read(path);
        if (!value || value.id !== id)
            throw new WorkbenchError(this.deps.files.existsSync(path) ? "record_invalid" : "workspace_missing", `workspace unavailable: ${id}`);
        return value;
    }
    operationStatus(operationId: string): Json {
        if (!operationId.trim())
            throw new WorkbenchError("operation_id_required", "operationId is required");
        const match = this.list().find(item => item.operationId === operationId || item.id === operationId);
        if (!match)
            throw new WorkbenchError("operation_not_found", "No Workspace operation record found for this ID. A create request rejected before journaling has no operation status.");
        return {
            operationId,
            workspaceId: match.id,
            treePath: match.treePath || null,
            stage: match.state || "unknown",
            result: match,
        };
    }
    identify(directory: string) {
        for (const w of this.list().sort((a, b) => String(b.treePath || "").length - String(a.treePath || "").length))
            if (w.state !== "removed" &&
                w.treePath &&
                inside(directory, w.treePath, true))
                return { matched: true, workspaceId: w.id, repoPath: null };
        return { matched: false, workspaceId: null, repoPath: null };
    }
}
