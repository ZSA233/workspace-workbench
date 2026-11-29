# Workspace Workbench engineering guide

The production backend is TypeScript under `paseo-plugin/server/backend/`.
`main.ts` only assembles the service and transport. Keep configuration/storage,
Git/process execution, Workspace lifecycle, runtime preparation, observation/cache,
and review-set logic in their respective modules. Python under `src/` is retained
for legacy compatibility and protocol-oracle tests; do not reintroduce it into the
plugin's production startup path.

`server/backend-supervisor.ts` owns one Node worker per canonical project config.
Plugin unload must retire only its own generation. Replacing a worker requires
verified socket/process ownership; do not kill a PID from an unverified file.
Keep the socket available for health checks during draining, release the SQLite
project lease on exit, and preserve unrelated socket paths. Git subprocesses use
argument arrays, bounded concurrency/output/timeouts and owned process groups.

Preserve schema-v1 records, Workspace IDs and unknown/history fields. Journal Git
mutations before execution and reconcile timed-out creation before retrying. Scope
additions must not silently expand an active execution or review. Permanent deletion
must preserve user modifications/commits and retain runtime history when filesystem
deletion fails. Do not add force-removal fallbacks.

Permission presets, initial worker intent and host planning state are separate.
Neither `running` nor `full-access` proves planning/execution state. Recheck host
mode at execution boundaries; never reset a reused worker to its initial mode or
redeliver an uncertain handoff automatically.

Each native session has one Workbench MCP entry, supplied by the current plugin.
Deduplicate verified Workbench-owned aliases; account for additive host runtime
configuration so saved-token sessions do not receive a second entry. Do not
add fallback/project-hashed/versioned entries alongside them. Migrate known legacy
project configurations with a private backup, preserving unrelated MCP servers,
comments and user settings. Do not terminate active sessions to clean up MCP.
Connectivity, saved session identity, creator provenance and execution bindings are
distinct: validate the exact session token and project; never infer an identity
from cwd/name or rewrite historical creators. Anonymous Git creation must report
missing attribution. Verify one effective entry, unchanged native history/mode,
creator association and role-limited tools after repeated reloads in an isolated
host. Keep tool descriptions compact and review catalog growth; do not force the
whole catalog into every prompt. See `docs/design/mcp-session-ownership.md`.
Gateway retries must resolve the current plugin installation path again: a host
update can retire the old checkout after loading the next plugin generation.

Use `npm --prefix paseo-plugin run typecheck` and the affected Node tests; the full
suite includes protocol, runtime/cache, handoff-image and Reviewer regressions.
Python comparisons use real temporary Git repositories when Python is available.
`node paseo-plugin/scripts/verify-live.mjs` loads the actual plugin in an isolated
Paseo home with an isolated project registry; it must not reload the user's normal
plugin or register temporary projects in their normal registry. Distinguish this
actual-host evidence from mocked Agent/session tests in execution reports.

Browser file delegation may use the versioned same-origin Access HTTP download adapter. Validate capability, token, host identity and the returned fixed handoff path before navigation; never accept arbitrary download origins or expose a business JavaScript bridge. Retain the legacy native Pocket save owner and mark browser handoff as delegated, not locally completed.

Archive topic integration uses the AI Assistant archive-v2 API. The external
service owns DWS, collection, discovery and model operations. The Workbench
connector owns project-followed groups, explicit original-material selection and
host session delivery; local following and remote discovery policy are separate.
Keep topic reads in `server/archive-topics.ts` and frozen previews/receipts in
`server/topic-materials.ts`. Refreshing must not expand selected materials.
Preserve legacy extension IDs, API-v1 compatibility and historical requirements.
