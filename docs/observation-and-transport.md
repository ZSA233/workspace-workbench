# Observation and MCP transport

The plugin owns repository observation and request lifetimes. Paseo's own Git
watcher/reconciliation is a separate subsystem and is not changed by this design.

## Repository observation

Version 0.29 uses [on-demand refresh](on-demand-refresh.md). Opening/returning to a
visible view, changing scope and explicit refresh own the source check. Cache age,
plugin startup, turn end and model cooldown expiry create no work. Concurrent
consumers share checks and original status; changed tokens refresh only active
payloads. There is no idle version poll or recursive Git watcher for ordinary
Git, preview, file-decoration or organizer reads.

Selected/visible commit dates use finite bounded queues. Offscreen Workspaces
retain their snapshots until selected, visible or included in an explicit full
check. Accepted tasks retain bounded completion polling and cancellation; errors
wait for another intent. File transfers with work continue progress polling.

Summary, graph, changes and diff retain versioned caches and last useful content.
Summary does not calculate numstat; Changes loads statistics on demand. Immutable
commit content is reused. Git concurrency, output/deadline bounds, mutation
journals and safe worker ownership remain enforced. Known mutations invalidate
state without activating idle repositories. The existing refresh icon represents
state without inserting explanatory rows.

## MCP and bridge lifetimes

The MCP entrypoint assembles a tool router and an independent input dispatcher.
Tool calls have four execution slots and sixteen queue slots. Ping, initialization,
tool discovery and cancellation do not wait behind RPCs. Duplicate active JSON-RPC
IDs are rejected. The 55-second deadline begins at receipt, includes queueing,
limits connect to eight seconds, and reserves one second for cleanup.

Every call owns its SDK client and WebSocket. Cancellation, EOF, signals and
connection/RPC timeout close the client and terminate the owned socket. Cleanup
failure is counted/logged without replacing a successful result. Ping/initialize
metadata includes the MCP build ID, request phases, queue age and failure counts.
Backend health includes a separate build ID, watcher state and Git command counts.
These are local diagnostics and never contain credentials or full request bodies.

The plugin process also owns one recoverable local Paseo API connection for Agent
operations. It reconnects without unloading the plugin when the host-provided API
transport stops responding. Read-only calls may retry once after reconnect;
uncertain writes are never replayed. Backend status reports this connection's
state, reconnect count, plugin-process memory and bounded per-method RPC counts.
The observation cache is a bounded in-memory map persisted as JSON; SQLite is
used only for the project backend's exclusive process lease.

A failed response after dispatch is not proof that a mutation did not execute.
Neither MCP nor Observer automatically replays mutations; the caller reconciles
using the durable request/workspace identity. Observer recovery retries only a
read-only whitelist. Invalid JSON is parsed before marking a bridge request settled,
so malformed responses reject and close instead of losing both completion and timeout.
Plugin unload closes outstanding bridge sockets.

## UI and historical ownership

Workbench execution/review orchestration is retired. Historical/unknown fields
remain preserved, and native Paseo sessions/retries retain host ownership. Current
session title demand is scoped to the visible host session and its explicit links;
Off, changed control revisions, external renames and uncertain writes keep their
existing guards. Source queries do not authorize a mutation.

## Verification

Run from the repository root:

```sh
npm --prefix paseo-plugin run typecheck
npm --prefix paseo-plugin test
node --experimental-strip-types paseo-plugin/scripts/verify-demand-observation.mjs
node paseo-plugin/scripts/verify-live.mjs
node --expose-gc --experimental-strip-types paseo-plugin/scripts/verify-resource-bounds.mjs
```

The demand verifier checks real isolated Git/source/model counters, title and
working marks, request sharing and desktop/mobile-width UI. Artifacts go to a
separate `/tmp/workbench-demand-proof-*` directory. Its model is a loopback fixture,
not the daily model, and it does not test Windows or physical mobile performance.

The live script starts a separate Paseo home/registry and verifies real plugin
loading, authorization, 100 injected local API disconnects, reload, worker crash
recovery and cleanup. It never reloads
the normal plugin. Optional `WORKBENCH_LIVE_UI=1` serves the bundled web UI and prints
an isolated URL and continuation-file path; create that file after visual inspection
so automated unload/cleanup continues. The wait is bounded to ten minutes.

For repeatable visual acceptance without an attached desktop browser:

```sh
npm --prefix paseo-plugin exec -- playwright install chromium
npm --prefix paseo-plugin run test:plugin-ui
```

This starts an isolated real Paseo daemon, opens its bundled UI in headless
Chromium, navigates the actual plugin, and verifies ten consecutive file edits,
idle Git cost, plugin reload, backend crash recovery, and deletion/empty state.
It saves screenshots and timings under `.local/verification/ui/`. No page mocks,
Agent prompts, production projects or normal plugin reloads are involved.
Full plugin reload recreates client module memory, so this test reopens the
selected file; a backend-only crash must preserve the existing page and recover
without reselection.

The bridge must not apply its one-second response TTL to versioned queries.
Otherwise a rapid edit can invalidate a query, receive a cached old response,
and consume the only version change without ever requesting the new snapshot.
The headless rapid-edit test and bridge regression test cover this race.

Tests include real native filesystem events, exact-root rejection, linked worktree
refs, ignored-but-tracked files, event storms, expired leases, watcher recovery,
malformed bridge responses, uncertain writes, MCP queue/EOF cancellation and one
hundred real SDK WebSocket handshake failures.

## Loading the change and limits

Existing Agent MCP processes keep their loaded code. Reloading the Paseo plugin
only replaces plugin/backend processes. The host must reconnect MCP (or start a new
session) to load new MCP code. Compare the two diagnostic build IDs separately.
Do not kill unrelated session processes or move Workspace roots to force adoption.

This change does not eliminate Paseo's own outer-repository scans. Report their
latency separately from plugin Git metrics. Watcher degradation preserves snapshots
with a warning; unknown operation outcomes preserve recovery identity. Neither a
healthy process nor passing API tests substitutes for visual acceptance.
