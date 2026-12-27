import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
// @ts-ignore repository packaging script
import { buildArchive } from '../../scripts/package_plugin.mjs';

test('release archive contains the gateway and shared connection runtime', async () => {
  const output = mkdtempSync(join(tmpdir(), 'workbench-release-'));
  try {
    const archive = await buildArchive(resolve(import.meta.dirname,'../..'),output);
    const entries = execFileSync('tar',['-tzf',archive],{encoding:'utf8'}).split('\n');
    for (const item of ['server/project-command-path.ts', 'client/tab-layout.ts']) {
      assert.ok(entries.includes(item), 'Missing project or navigation runtime: ' + item);
    }
    for (const retired of ['mcp.mjs', 'shared/mcp-dispatcher.mjs', 'server/orchestrator.ts', 'server/agent-provider.ts', 'server/session-tools.ts', 'server/agent-review.ts', 'server/handoff-bundles.ts', 'client/session-recovery.tsx', 'scripts/install-native-recovery-host.mjs']) assert.equal(entries.includes(retired), false, `Retired stdio MCP must not ship: ${retired}`);
    assert.ok(!entries.some(entry => entry.startsWith('server/session-recovery/')||entry.startsWith('server/review/')), 'Retired workflow runtimes must not ship');
    assert.ok(!entries.some(entry => entry.startsWith('client/pocket-sdk/')), 'Release must not contain the retired Pocket sidebar SDK');
    assert.ok(!entries.includes('server/native-chat-media.mjs'), 'Version-bound native preload is research only');
    assert.ok(!entries.some(entry=>entry.startsWith('tests/')), 'Research fixtures must stay outside the release');
    for (const file of ['server/organizer/ledger.ts','server/workspace-skills/local.ts','shared/local-skills.ts','skill-packages/lanhu-mcp/manifest.json','skill-packages/lanhu-mcp/SKILL.md','skill-packages/lanhu-mcp/scripts/call.mjs','skill-packages/dingtalk-resources/manifest.json','skill-packages/dingtalk-resources/SKILL.md','skill-packages/dingtalk-resources/references/resources.md','skill-packages/host-call.mjs','server/workspace-skills/service.ts','server/workspace-skills/reads.ts','server/backend/html-preview.ts','server/backend/html-preview-builder.ts','server/backend/parse-srcset.d.ts','shared/html-preview-rpc.ts','client/html-preview-view.tsx','client/native-preview-panel.tsx','client/mp4-stream.ts','client/document-pdf-view.tsx','client/pdf-book.tsx','client/pdf-contents.tsx','client/pdf-layout.ts','client/pdf-sheet.tsx','client/pdf-reader.ts','client/pdf-worker.d.ts','server/pdf-assets.ts','shared/pdf-assets.ts','shared/preview-registry.ts','shared/native-document.ts','server/native-document.ts','shared/extensions/project-communications/shared.ts','shared/extensions/project-communications/service-contract.ts','client/extensions/project-communications/topics-panel.tsx', 'client/extensions/project-communications/topic-row.tsx', 'client/extensions/project-communications/topic-basket.tsx', 'client/extensions/project-communications/topic-settings.tsx', 'client/extensions/project-communications/topic-ui.tsx', 'client/use-topics.ts', 'client/topic-selection.ts', 'shared/extensions/project-communications/topics.ts', 'shared/artifact-limits.ts', 'server/archive-topics.ts', 'server/topic-materials.ts', 'client/extensions/project-communications/ui.tsx','server/communications-connection.ts','mcp-gateway.mjs','shared/request-scheduler.mjs','shared/mcp-router.mjs','server/paseo-endpoint.mjs','server/backend/observation-records-worker.ts','server/backend/observation-records.ts','server/backend/derived-json.ts', 'server/backend/prepare-worker.ts', 'server/backend/prepare-tasks.ts', 'server/backend/operation-storage.ts', 'shared/task-state.ts']) assert.ok(entries.includes(file),file);
  } finally { rmSync(output,{recursive:true,force:true}); }
});
