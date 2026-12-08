import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import WebSocket from "ws";
import { withMcpConnection } from "./mcp-connection.mjs";
import { localPaseoEndpoint } from "../server/paseo-endpoint.mjs";
import { isMutation, stableRequestId } from "./mcp-policy.mjs";
import { probePaseo } from "./mcp-readiness.mjs";
import { integrationExperimentEnabled } from '../server/integration-experiment.mjs';
const require = createRequire(import.meta.url);
const packageMetadata = require("../package.json");
const connectionTool = { name: 'workbench_connection_status', description: 'Check connectivity and exact project/session identity.' };
const publicTools = [
    { name: 'workbench_workspace_create', description: 'Create/reuse a Git Workspace without starting a session. Keep requestId after uncertain results.' },
    { name: 'workbench_workspace_add_repositories', description: 'Add repositories to an existing flat managed Workspace without starting a session.' },
    { name: 'workbench_workspace_operation_status', description: 'Read a journaled Workspace creation or runtime preparation by operationId.' },
    { name: 'workbench_change_notes_read', description: 'Freeze changed locations and existing explanations. Follow nextOffset or supply up to 8 paths. Do not invent requirement evidence.' },
    { name: 'workbench_change_notes_write', description: 'Write explanations with line anchors and expectedRevision; retry the same requestId. Cannot approve for the user.' }, connectionTool
];
const integrationTool = { name: 'workbench_workspace_integrate', description: 'Experimental staged Git integration and read-only source-session history. Disabled by default; keep operationId for recovery.' };
function runtimeContext(overrides = {}) {
    const env = { ...process.env, ...overrides };
    const role = overrides.role || env.WORKBENCH_ROLE || (env.WORKBENCH_REVIEW_ONLY === '1' ? 'reviewer' : env.WORKBENCH_EXECUTION_REPORT_ONLY === '1' ? 'execution-report' : env.WORKBENCH_EXECUTION_REPORT === '1' || env.WORKBENCH_WORKER_WORKSPACE ? 'worker' : 'interactive');
    return { role, endpoint: overrides.endpoint || localPaseoEndpoint() || env.WORKBENCH_PASEO_ENDPOINT, projectConfig: Object.hasOwn(overrides, 'projectConfig') ? overrides.projectConfig : env.WORKBENCH_PROJECT_CONFIG, token: Object.hasOwn(overrides, 'token') ? overrides.token : env.WORKBENCH_AGENT_TOKEN };
}
function toolsFor(runtime) { return runtime.role !== 'interactive' ? [connectionTool] : integrationExperimentEnabled() ? [...publicTools, integrationTool] : publicTools; }
const repositorySelectorsSchema = {
    type: "array", minItems: 1, items: { type: "string", minLength: 1 },
    description: "Select repositories by configured ID, path, or unique display name. Exact IDs take priority. Use an absolute source checkout path such as /project/h5/compose to disambiguate.",
};
const repositoryBaseRefsSchema = {
    type: "object", additionalProperties: { type: "string" },
    description: 'Map selected repositories to Git refs. Use the same IDs or absolute source paths as in repositories, for example {"/project/h5/compose":"HEAD"}.',
};
// Optional metadata on existing calls; never adds a workflow round trip.
const usageProperties = {
    purpose: { enum: ["development", "test-integration", "diagnostic"], description: "Optional purpose. Guidance defaults new development to production, test-integration to TEST. Explicit refs/Gitlink pins win. Omit for legacy defaults. Merge development into TEST; inspect extra TEST commits before merging back." },
    requirementWorkspaceIds: { type: "array", maxItems: 32, items: { type: "string", minLength: 1 }, description: "Requirement sources for test/diagnostic carriers, frozen to instances. Continue development there. Return independent carrier fixes to these sources; unrelated TEST work is excluded from production status." },
};
const workspaceCreateSchema = {
    type: "object", required: ["name"], additionalProperties: false,
    properties: {
        ...usageProperties,
        requestId: { type: "string", minLength: 1, description: "Optional creation identity. After a timeout or lost response, query status using this ID and keep the same inputs for recovery." },
        name: { type: "string", minLength: 1 },
        taskBrief: { type: "string", maxLength: 4000, description: "Optional one-sentence requirement or bug goal for summaries and title previews. Does not change Workspace identity." },
        taskKind: { type: "string", enum: ["requirement", "bug", "change", "discussion"] },
        repositories: { ...repositorySelectorsSchema, description: `${repositorySelectorsSchema.description} Omit for a Gitlink source. Flat creation defaults to the parent's scope or all enabled repositories.` },
        parentWorkspaceId: { type: "string", minLength: 1, description: "Flat Workspace whose committed repository HEADs supply defaults for a derived Workspace. Does not copy uncommitted changes." },
        sourceWorkspaceId: { type: "string", minLength: 1 },
        branchName: { type: "string", minLength: 1 },
        rootBaseRef: { type: "string", minLength: 1 },
        baseRefs: { ...repositoryBaseRefsSchema, description: `${repositoryBaseRefsSchema.description} For flat creation, keys resolve within the selected repositories. For a Gitlink source, use child paths relative to the outer checkout.` },
    },
};
const workspaceAddRepositoriesSchema = {
    type: "object", required: ["workspaceId", "repositories"], additionalProperties: false,
    properties: {
        workspaceId: { type: "string", minLength: 1 },
        repositories: repositorySelectorsSchema,
        baseRefs: repositoryBaseRefsSchema,
    },
};
const workspaceOperationStatusSchema = {
    type: "object", required: ["operationId"], additionalProperties: false,
    properties: { operationId: { type: "string", minLength: 1, description: "Use the returned operationId or the original creation requestId if its result is uncertain. Correct explicit validation errors before resubmitting." } },
};
const integrationSchema = {
    type: 'object', required: ['action'], additionalProperties: false,
    properties: {
        action: { enum: ['capabilities', 'list', 'start', 'status', 'continue', 'apply', 'cancel', 'cleanup', 'read-file', 'write-file', 'history'] },
        requestId: { type: 'string', description: 'Required for start. Retry the same ID and inputs after an uncertain response; inspect status before continuing.' },
        operationId: { type: 'string', pattern: '^[a-f0-9]{64}$' }, workspaceId: { type: 'string' }, instanceKey: { type: 'string' },
        sources: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'object', required: ['id', 'instanceKey'], properties: { id: { type: 'string' }, instanceKey: { type: 'string' } }, additionalProperties: false } },
        repositories: { type: 'array', minItems: 1, maxItems: 32, items: { type: 'string' } },
        registerOnly: { type: 'boolean', description: 'Verify already-merged source HEAD ancestry and record links only; never re-merge.' },
        repositoryId: { type: 'string' }, path: { type: 'string' }, content: { type: 'string', maxLength: 524288 }, revision: { type: 'string' },
        sourceAgentId: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 100 }, cursor: { type: 'object', required: ['epoch', 'seq'], properties: { epoch: { type: 'string' }, seq: { type: 'integer' } } },
    },
};
function callArguments(message) {
    const params = message?.params && typeof message.params === "object" ? message.params : {};
    const candidate = params.arguments ?? params.args ?? params.input;
    if (candidate && typeof candidate === "object" && !Array.isArray(candidate))
        return candidate;
    if (typeof candidate === "string") {
        try {
            const parsed = JSON.parse(candidate);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
                return parsed;
        }
        catch { }
    }
    const { name: _name, arguments: _arguments, args: _args, input: _input, ...direct } = params;
    return direct;
}
function toolInputSchema(name) {
    if (name === integrationTool.name)
        return integrationSchema;
    if (name.startsWith('workbench_change_notes_'))
        return changeNotesSchema(name.endsWith('write'));
    return ({ workbench_workspace_create: workspaceCreateSchema, workbench_workspace_add_repositories: workspaceAddRepositoriesSchema, workbench_workspace_operation_status: workspaceOperationStatusSchema })[name] || { type: 'object', additionalProperties: false, properties: {} };
}
function toolDescriptor(tool) { return { ...tool, inputSchema: toolInputSchema(tool.name), annotations: { readOnlyHint: !isMutation(tool.name), destructiveHint: false } }; }
export function toolCatalog(overrides = {}) { return toolsFor(runtimeContext(overrides)).map(toolDescriptor); }
export async function handle(message, lifecycle = {}, overrides = {}) {
    const runtime = runtimeContext(overrides);
    if (message.method === 'initialize')
        return { protocolVersion: message.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'workspace-workbench', version: packageMetadata.version }, instructions: 'Use workspace_create for a Git worktree; use native Paseo tools for sessions. After an uncertain create query operation_status with the same requestId; never create a manual replacement worktree.' };
    if (message.method === 'ping')
        return {};
    if (message.method === 'tools/list')
        return { tools: toolCatalog(overrides) };
    const skillCall = message.method === 'workbench/skills/call';
    if (skillCall) message = { ...message, method: 'tools/call', params: { name: 'workbench_skill_call', arguments: message.params } };
    if (message.method !== 'tools/call')
        throw Error('method_not_found');
    let args = callArguments(message);
    const tool = (skillCall && runtime.role === 'interactive' ? {name:'workbench_skill_call'} : undefined) || toolsFor(runtime).find(t => t.name === message.params?.name) || (runtime.role === 'interactive' && message.params?.name === integrationTool.name && ['list', 'status', 'cancel', 'cleanup', 'read-file', 'history'].includes(args.action) ? integrationTool : undefined);
    const failure = (code, dispatched = false, stage = 'context') => ({ content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: code.split(':')[0], message: code, retryable: !dispatched && !['workbench_agent_token_unavailable', 'workbench_project_config_unavailable', 'workbench_tool_unavailable'].includes(code) && /unavailable|timeout|not_dispatched/.test(code), dispatched, stage, nextAction: dispatched ? 'check_status_then_retry_same_identity' : code === 'workbench_agent_token_unavailable' ? 'resume_session_to_attach_workbench' : 'check_connection_then_retry_same_identity', ...(args.requestId ? { requestId: args.requestId } : {}), ...(tool?.name === 'workbench_workspace_create' ? { statusTool: 'workbench_workspace_operation_status' } : {}) } }) }], isError: true });
    if (!tool)
        return failure('workbench_tool_unavailable');
    if (tool.name === connectionTool.name) {
        const status = await probePaseo(lifecycle, { ...(runtime.projectConfig ? { projectConfig: runtime.projectConfig } : {}), ...(runtime.token ? { token: runtime.token } : {}) });
        return { content: [{ type: 'text', text: JSON.stringify({ ...status, context: { projectConfigured: !!runtime.projectConfig, agentTokenPresent: !!runtime.token, identityValidated: status.context?.identityValidated === true, ...(status.context?.agentId ? { agentId: status.context.agentId } : {}), ...(!runtime.projectConfig ? { nextAction: 'open_session_in_registered_project' } : !runtime.token ? { nextAction: 'resume_session_to_attach_workbench' } : {}) } }) }], isError: !status.ok };
    }
    if (tool.name === 'workbench_workspace_create' && !args.requestId)
        args = { ...args, requestId: stableRequestId('create', runtime.projectConfig, args) };
    if (!runtime.endpoint)
        return failure('workbench_paseo_endpoint_unavailable');
    if (!runtime.projectConfig)
        return failure('workbench_project_config_unavailable');
    const nativeGit = ['workbench_workspace_create', 'workbench_workspace_add_repositories', 'workbench_workspace_operation_status'].includes(tool.name);
    if (!nativeGit && !runtime.token)
        return failure('workbench_agent_token_unavailable');
    const method = skillCall ? 'skill-call' : tool.name === integrationTool.name ? 'integration' : tool.name.startsWith('workbench_change_notes_') ? 'change-notes' : tool.name === 'workbench_workspace_create' ? 'workspace-create' : tool.name === 'workbench_workspace_add_repositories' ? 'workspace-add-repositories' : 'workspace-operation-status';
    const input = { ...args, projectConfig: runtime.projectConfig, ...(runtime.token ? { token: runtime.token } : {}), ...(tool.name.startsWith('workbench_change_notes_') ? { action: tool.name.endsWith('write') ? 'write' : args.list ? 'list' : 'read' } : {}) };
    const sockets = new Set();
    const client = new DaemonClient({ url: runtime.endpoint, clientId: `workbench-mcp-${randomUUID()}`, clientType: 'mcp', reconnect: { enabled: false }, webSocketFactory: (url, options) => { const socket = new WebSocket(url, options?.protocols, { headers: options?.headers }); sockets.add(socket); socket.on('error', () => { }); socket.once('close', () => sockets.delete(socket)); return socket; } });
    try {
        const result = await withMcpConnection(client, () => client.invokePluginRpc('workspace-workbench-paseo', 'workspace.workbench.' + method, input), { ...lifecycle, forceClose: () => { for (const socket of sockets)
                socket.terminate(); sockets.clear(); } });
        return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: result?.ok === false };
    }
    catch (error) {
        return failure(error instanceof Error ? error.message : String(error), !!error?.workbenchDispatched || String(error).includes('workbench_request_uncertain_retry_same_identity:'), error?.stage || 'rpc');
    }
}
function changeNotesSchema(write) {
    const str = { type: 'string', minLength: 1 };
    const anchor = { anyOf: [
            { type: 'object', description: 'Normal text: anchor the relevant captured code lines. Use old for deleted lines, new for added lines. A single line has start=end.', additionalProperties: false, required: ['path', 'side', 'start', 'end'], properties: { path: str, side: { enum: ['old', 'new'] }, start: { type: 'integer', minimum: 1 }, end: { type: 'integer', minimum: 1 } } },
            { type: 'object', description: 'Only binary, Gitlink, truncated or line-free changes such as pure renames. Complete text with patch lines must use a line anchor.', additionalProperties: false, required: ['path', 'side'], properties: { path: str, side: { enum: ['file'] } } }
        ] };
    const content = { type: 'object', additionalProperties: false, required: ['title', 'reason', 'behavior', 'basis', 'perspective', 'anchors'], properties: { title: str, reason: str, behavior: str, basis: { enum: ['requirement', 'autonomous', 'missing-context'] }, requirement: { type: 'string' }, perspective: { enum: ['implementer', 'inferred'] }, question: { type: 'string' }, evidence: { type: 'string' }, anchors: { type: 'array', minItems: 1, maxItems: 32, items: anchor } } };
    return { type: 'object', additionalProperties: false, required: ['workspaceId', 'repoPath', ...(write ? ['batch'] : [])], properties: { workspaceId: str, repoPath: str, ...(write ? { batch: { type: 'object', additionalProperties: false, required: ['requestId', 'snapshotId', 'operations'], properties: { requestId: str, snapshotId: str, operations: { type: 'array', minItems: 1, maxItems: 32, items: { type: 'object', additionalProperties: false, required: ['id', 'expectedRevision', 'action'], properties: { id: str, expectedRevision: { type: 'integer', minimum: 0 }, action: { enum: ['upsert', 'withdraw'] }, content } } } } } } : { list: { type: 'boolean', description: 'Read existing explanations in nextOffset pages without Git work' }, scope: { enum: ['branch', 'working', 'commit', 'compare'] }, comparison: { type: 'object', properties: { fromRef: str, toRef: str, fromLabel: { type: 'string', description: 'Optional display name for the fixed fromRef SHA; never resolved as a ref' }, toLabel: { type: 'string', description: 'Optional display name for the fixed toRef SHA; never resolved as a ref' }, mode: { enum: ['endpoints', 'contribution'] } } }, commitSha: str, paths: { type: 'array', maxItems: 8, items: str }, offset: { type: 'integer', minimum: 0 }, snapshotId: str }) } };
}
