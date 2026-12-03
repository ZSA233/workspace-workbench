import { createHash } from "node:crypto";
const shortReads = new Set(['workbench_connection_status']);
const mutations = new Set(['workbench_workspace_create', 'workbench_workspace_add_repositories', 'workbench_change_notes_write', 'workbench_workspace_integrate']);
export function isMutation(name) { return mutations.has(name); }
export function requestBudget(message, fullBudget = 55000) {
    return message?.method === "tools/call" && shortReads.has(message?.params?.name)
        ? Math.min(fullBudget, 6000) : fullBudget;
}
function canonical(value) {
    if (Array.isArray(value))
        return value.map(canonical);
    if (value && typeof value === "object")
        return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
    return value;
}
export function stableRequestId(kind, projectConfig, args) {
    const input = { ...args };
    delete input.requestId;
    const hash = createHash("sha256").update(JSON.stringify(canonical({ kind, projectConfig, input }))).digest("hex").slice(0, 32);
    return `workbench-${kind}-${hash}`;
}
