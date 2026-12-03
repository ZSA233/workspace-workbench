# Workspace integration 0.26.0 verification

This release is based on `1de0a6f` on main, including the 0.25.0 DingTalk requirement material and manual status features. Their implementation is retained.

## Implementation boundaries

- The experiment is disabled by default. Workbench's own `workspace-workbench/experiments.json` under `PASEO_HOME` controls it at request boundaries. A valid version-1 file overrides the optional legacy environment variable; invalid configuration fails closed.
- Enabling/disabling the experiment does not require restarting Paseo. This verification updated/reloaded only the plugin; the host supervisor and worker PIDs remained unchanged throughout the corrected verification run.
- Workspaces, source sessions and per-repository commit versions are linked in a separate experimental journal. Existing usage, configuration, execution intent, permissions, review conclusions and source histories are not copied or overwritten.
- The Git-page amber TEST ancestry banner is removed independently of the experiment.

## Results

| Check | Result |
| --- | --- |
| TypeScript typecheck on latest main | Pass |
| Full Node suite, including both sets of changes | 1,207 passed; 0 failed; 0 skipped |
| Installed plugin, existing user home | 13 checks passed |
| Installed cancellation/disabled-state recovery | Pass |
| Packaging and version metadata | Pass |

The installed-plugin run used the existing configured Web app entry and actual plugin RPC/HTTP MCP, with real Git worktrees in a registered project. It did not add a project to the normal registry. Two dedicated native test Workspaces and an empty source conversation were created without a prompt or model turn. The Git acceptance Workspaces were removed after exact identity, clean-directory and HEAD checks; the native test Workspaces were archived.

The installed flow exercised:

1. Existing conversation identity, provider thread, planning/permission modes, original HTTP MCP address and token continued to work after the plugin update.
2. UI source selection created a genuine add/add conflict in an owned staging worktree. The target HEAD and worktree remained unchanged.
3. Reloading only the plugin preserved the operation, conflict files and target. The dialog reopened the same operation.
4. The conflict editor saved with a revision check; Continue created a checked result. Apply included the fixed source commit in the target and preserved both Workspace metadata records.
5. The source link resolved to the archived native test conversation without resuming it. Its deliberately empty history was readable; this check does not claim to import or verify a full conversation archive.
6. The existing session-owned HTTP MCP entry completed register-only reception and source lookup without repeating the Git merge.
7. Explicit cleanup removed only the clean owned staging worktree. Existing source checkout HEAD/dirty files and the project registry remained unchanged.
8. A second real conflict was edited, then cancelled while the experiment was disabled. The edited resolution remained readable, the target stayed unchanged and dirty cleanup was rejected. Only the test's owned resolution was committed in its staging directory to permit safe fixture cleanup.
9. Disabling the plugin-owned switch rejected new writes, hid the experimental MCP tool and retained the original tool catalog and completed receipts. Re-enabling it changed neither host PID.

Browser evidence used repository Playwright and Chromium 156 at desktop and 390px width. There were no page JavaScript exceptions. This is browser evidence, not a physical Pocket/phone claim. Screenshots and detailed receipts are retained locally under `/tmp/wb-integration-activation/` rather than uploaded with source.

## Limits

The first experimental version supports configured flat managed Workspaces in one project. Gitlink integration and inferred squash/cherry-pick source registration are outside this version. Multi-repository application is journaled per repository rather than an atomic transaction. Active target tasks/reviews, dirty directories or changed identities stop only the explicit experimental operation; ordinary existing workflows are not intercepted.
