# Workspace Workbench engineering guide

The production backend is TypeScript under `paseo-plugin/server/backend/`.
`main.ts` only assembles the service and transport. Keep configuration/storage,
Git/process execution, Workspace lifecycle, runtime preparation, observation/cache,
and Git comparison logic in their respective modules. Python under `src/` is retained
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

Keep one maintained production implementation and one HTTP Workbench MCP entry per
native session, supplied by the installed plugin. Upgrades must migrate and replace
owned legacy entries instead of keeping parallel copies or version-specific paths.
Verify existing sessions use the current implementation after updates. Migration
and protocol details belong in `docs/design/mcp-session-ownership.md`.

Use `npm --prefix paseo-plugin run typecheck` and the affected Node tests; the full
suite includes protocol, runtime/cache, material-image and retired-interface regressions.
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

## Skill integration

Workbench installs each Skill once per project, in the main work area's
`.agents/skills/<id>/`. Resolve the canonical project config and use
`ProjectSkills.area` and its project owner. Never offer a Workspace picker,
accept a checkout as the install target, or install copies in child repositories.
Show bundled Skills under 内置技能 with the project path and one install/disable
action. Existing and future Workspaces in the same project share the root package.
Exclude separately registered nested projects and other projects.

Installation scope is independent of runtime dependencies. Standalone Skills
must work without a Workbench token, gateway, Communications account or new MCP
registration. For child Git roots, contribute the verified canonical SKILL.md
path on session open while preserving other instructions and the actual cwd.
Host-mediated Skills retain their own session, permission and receipt checks.
Never enable a project from a legacy per-Workspace installation without explicit
project installation. Preserve modified, unowned and ambiguous files.
See docs/design/workspace-skills.md for the integration and verification checklist.
