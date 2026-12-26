# On-demand Workbench refresh

Version 0.29 removes the recurring source-refresh design. Cached data can remain
stale while unused. Expiry is eligibility for the next check, never a scheduler.

## Intent and scope

- Opening or returning to the visible Workbench checks its selected Workspace.
- Changing selection checks the new scope; cached views paint immediately.
- Opening the selector and scrolling check the selected and visible rows only.
- The existing refresh button checks the current scope directly. Full-project
  commit/date checks remain an explicit action with progress and cancellation.
- An opted-in native title follows the current visible host session's linked
  requirement scope. Off, unavailable and externally renamed sessions stop
  before Git. There is no subscription to every host session or turn-end event.
- A supported host/browser foreground event is required. When the host offers
  no reliable event while Workbench is closed, titles wait for Workbench use or
  explicit refresh; polling is not a substitute.

## Work ownership

`RepositoryDemand` shares a scoped check with concurrent consumers and limits
Workspace admission to two. Original status producers join Git/file consumers;
ordinary status reads have no wall-clock cache bucket. A 1.5-second reuse window
combines duplicate events without a timer. Explicit refresh bypasses settled
proof, while still joining in-flight work.

The check reads HEAD/base metadata, one shared root/status result, up to 80 dirty
path attributes and, for Git/compare views, one ref listing per common Git
directory. It does not enumerate history, compute diffs or fetch remotes. Larger
dirty sets conservatively invalidate working content on that demand. Missing
conventional refs avoid needless Git fallback; packed/symbolic/reftable and
object-expression cases keep bounded fallback. Changed tokens refresh only
active dependent content; fixed commit content remains immutable.

Ordinary Git, production materials, previews and file decorations track paths
without registering recursive repository watches. Known local mutations still
invalidate cached state, and directory watches/receipts retain file-operation
correctness. Native watcher infrastructure remains independently testable; it
does not own automatic Git payload refreshes.

The file tree requests each visible batch once and keeps its rows on screen
while the decoration cache refreshes. A raced Git publication or a source
change during the read permits one retry for the same live Workspace instance.
The retry can reuse the status published by the Git view. Cancellation detaches
only that consumer. Repeated invalidation or Git errors leave the previous
marks stale, or unknown when there is no prior result.

`WorkspaceActivityIndex` drains finite selected/visible or explicit full-scan
queues. It retains four HEAD/two Git concurrency limits and shared commit dates.
No idle tick discovers new work. Expired view leases retain sequence fences so
late messages cannot revive an old selection. Status polls do not expand scope.

`SessionDemand` shares focus consumers, stops later source batches on cancellation
and cancels an unnecessary focus job when its last owner leaves. Manual jobs
retain their owner. Title proofs, frozen associations, Off/control revisions,
external rename protection and uncertain-write journals remain authoritative.
Errors and model cooldowns wait for another demand; reload installs no timers.
Git facts reuse unchanged summaries, and working/production marks can update
without model regeneration.

The coordinator has no recurring version poll or transport-retry loop. Only
already accepted finite task status and bounded publication follow-ups can have
completion timers. Cache inventory, file-tree and idle transfer refresh loops
also stop; foreground/selection/manual entry remains. Transfer tasks with work
retain their bounded progress polling.

## Presentation and verification

The existing refresh icon keeps its slot and dimensions: normal, amber stale,
accent busy and red failure. Clicking refreshes, long press opens existing
details. Cache expiry adds no explanatory row, banner or modal.

Run `npm --prefix paseo-plugin run typecheck`, affected Node tests and the full
suite. `verify-demand-observation.mjs` launches the actual plugin in an isolated
Paseo home/registry, with real temporary Git and a loopback model fixture. It
checks idle Git/source/model counters, explicit title/mark updates, burst sharing,
branch-only invalidation and actual desktop/mobile-width rendering. Reports and
screenshots go to `/tmp`, never the daily home. This proves the tested host and
browser flows, not Windows or physical mobile performance.
