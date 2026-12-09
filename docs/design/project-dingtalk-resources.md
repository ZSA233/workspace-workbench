# Project DingTalk resources

Enable and select the existing Communications source once per registered project.
Project identity is the canonical project config path, never a broad sourceRoot.
All registered Workspace roots and their live session directories inherit it.
Nested projects and other projects do not. No credentials enter the Skill.

Codex skills/list was probed with a Skill above an independent child Git root:
the ancestor Skill was not discovered. Therefore the project policy is central,
while session-open automatically projects the bundled Skill into each actual
working directory. Disposable Workspaces carry no independent configuration.
Existing owned per-Workspace installations remain compatible; modified/unowned
files are never adopted or overwritten. Disable revokes inherited sessions
immediately. Changing settings requires reopening existing sessions.

The plugin dialog only manages this capability: account, enablement, writes,
default destination, and compact per-Workspace availability. Existing connection
settings retain ownership of endpoints/tokens. One authenticated account can be
selected automatically; multiple accounts require a choice.

Writes reuse Communications' durable receipts and an agent-owned local request
journal. A lost HTTP response permits receipt queries only, never another POST.
Planning sessions cannot submit. Local uploads are bounded to regular files in
the exact session directory; symlinks and escaping paths are rejected.

Online edits use JSONML and expectedRevision. Markdown supports online creation
and append; Markdown and Excel originals can be uploaded without conversion.
No automatic background synchronization or unrelated UI redesign is included.

## Validation

Validated from origin/main 6edf2a7 in a registered development Workspace.

- TypeScript check and Skill quick validation passed; npm package dry run includes
  project policy, write owner and the bundled Skill/caller.
- 22 focused Node cases cover legacy ownership, project inheritance, independent
  Git-root discovery, project separation, disposal/recreation, revocation, local
  file bounds, original Excel bytes, planning denial and lost-response recovery.
- Actual isolated Paseo plugin with protocol Agent and HTTP service fixtures:
  six browser checks passed on desktop and 390px mobile. New Workspace session-open
  prepared the package automatically; installed caller exercised real session
  gateway reads, write recovery and uploads. No model turn or real DingTalk write.
- Browser had no page errors or horizontal overflow. The host's existing React
  Native animation fallback warning remained; no unrelated UI was changed.
- One existing cold gateway latency check exceeded its 2s assertion during
  concurrent checks; isolated rerun passed in 581ms without changing the assertion.

Communications supplies the paired source-write endpoints; old services can still
read, but cannot enable editing/upload. This branch is not a deployment or a
claim that a real remote document edit has been verified. Raw reports and
screenshots remain outside Git.
