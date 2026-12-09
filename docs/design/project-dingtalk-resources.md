# Project DingTalk resources

Enable and select the existing Communications source once per registered project.
Project identity is the canonical project config path, never a broad sourceRoot.
All registered Workspace roots and their live session directories inherit it.
Nested projects and other projects do not. No credentials enter the Skill.

The bundled Skill lives once at the project area's `.agents/skills/dingtalk-resources`,
even when that area is not a Git repository. Project area means the owner of the
canonical project config, not a broad sourceRoot. Creating Workspaces or opening
sessions never installs a copy in their checkouts.

Codex's native catalog can stop at an independent child Git root. Session-open
therefore uses the host's transient appendSystemPrompt contribution to reference
the canonical SKILL.md on demand. This is not persisted in Agent configuration,
does not change modes and preserves other instruction contributions. Native
catalog verification checks the canonical area; it does not claim native ancestor
discovery inside every child repo. Exact cwd and Workspace instance still scope
authorization, uploads, materials, approvals and receipts. Their scope keys do
not depend on the physical package location, preserving existing history.

On upgrade, enabling the project and session-open prepare the canonical package
and retire only copies journaled as inherited from this exact project. Every
managed file is checked for unchanged bytes and real path components before
removal. Modified files, unowned extras, symlinks and another project's copies
remain; only empty managed parent directories are removed. An audit stays under
workspace-skills/migrations. Retained edited copies stay disabled. Explicit
legacy per-Workspace installations remain compatible until project activation.
Disable revokes inherited sessions immediately. Changed settings or package
versions require reopening existing sessions.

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

The central-root correction was developed from origin/main 666d778 in the
existing registered development Workspace.

- TypeScript check and Skill quick validation passed; npm package dry run includes
  project policy, write owner and the bundled Skill/caller.
- Focused Node cases cover legacy ownership, a non-Git project area, independent
  Git children without copied Skill files, project separation, disposal/recreation,
  unchanged-copy migration, user edits/extras/symlinks, replacement instances,
  revocation, local file bounds, planning denial and lost-response recovery.
- Actual isolated Paseo plugin with protocol Agent and HTTP service fixtures:
  six browser checks passed on desktop and 390px mobile. Captured provider launch
  instructions contain the canonical SKILL.md; existing and new Git Workspaces
  have no `.agents` copies. The single caller exercised exact-cwd gateway reads,
  write recovery and original Excel uploads. No model turn or real DingTalk write.
- Browser had no page errors or horizontal overflow. The host's existing React
  Native animation fallback warning remained; no unrelated UI was changed.

Communications supplies the paired source-write endpoints; old services can still
read, but cannot enable editing/upload. Protocol/UI validation uses fixtures;
real-host deployment and cleanup are recorded separately in
[the central Skill verification](../verification/project-skill-root-20261209.md).
Raw reports and screenshots remain outside Git.
