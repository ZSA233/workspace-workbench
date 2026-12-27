#!/usr/bin/env node
/** Create the self-contained, source-based Paseo plugin archive. */

import { mkdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkMetadata, readVersion } from "./version.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entries = [
  "client", "server", "shared", "backend", "scripts", "skill-packages", "index.client.tsx", "index.server.ts",
  "mcp-gateway.mjs", "paseo-plugin.json", "tsconfig.json", "README.md", "FILES.md", "OUTBOUND-FILES.md", "ORGANIZER.md", "INTEGRATION-EXPERIMENT.md", "package.json", "package-lock.json",
];

export async function buildArchive(base = root, outputDir = join(base, "dist")) {
  const errors = await checkMetadata(base);
  if (errors.length) throw new Error(`version metadata is inconsistent:\n${errors.join("\n")}`);
  await mkdir(outputDir, { recursive: true });
  const version = await readVersion(base);
  const archive = join(resolve(outputDir), `workspace-workbench-paseo-${version}.tar.gz`);
  execFileSync("tar", ["-czf", archive, "-C", join(base, "paseo-plugin"), ...entries], { stdio: "inherit" });
  const contents = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" }).split("\n");
  for (const entry of ['server/backend/workspace-integration.ts', 'server/backend/integration-storage.ts', 'server/workspace-integration.ts', 'shared/workspace-integration.ts', 'server/integration-experiment.mjs', 'server/integration-experiment.d.mts', 'client/workspace-integration-dialog.tsx', 'INTEGRATION-EXPERIMENT.md']) {
    if (!contents.includes(entry)) throw new Error(`release archive missing experimental integration entry: ${entry}`);
  }
  const observationRuntime = [
    'client/test-overview.tsx', 'client/test-page.tsx', 'client/test-observation.ts', 'client/test-ui.tsx',
    'client/test-review.tsx', 'client/test-runs.tsx', 'client/use-test-entry.ts', 'shared/test-observation.ts', 'server/backend/test-observation.ts',
    'shared/build-id.mjs', 'server/bounded-map.ts', 'server/backend/production-tree.ts', 'server/backend/production-patches.ts', 'server/backend/file-decoration-index.ts',
    'server/usage/worker.ts', 'server/usage/collector.ts', 'server/usage/catalog.ts', 'server/usage/opencode.ts',
    'server/usage/health.ts', 'server/usage/queue.ts', 'server/usage/rollups.ts', 'server/usage/selection.ts', 'server/usage/store.ts',
  ];
  for (const required of [...observationRuntime,'server/organizer/ledger.ts','server/workspace-skills/local.ts','shared/local-skills.ts','skill-packages/lanhu-mcp/manifest.json','skill-packages/lanhu-mcp/SKILL.md','skill-packages/lanhu-mcp/scripts/call.mjs','skill-packages/dingtalk-resources/manifest.json','skill-packages/dingtalk-resources/SKILL.md','skill-packages/dingtalk-resources/references/resources.md','skill-packages/host-call.mjs','server/workspace-skills/service.ts','server/workspace-skills/reads.ts','server/backend/html-preview.ts','server/backend/html-preview-builder.ts','server/backend/parse-srcset.d.ts','shared/html-preview.ts','shared/html-preview-rpc.ts','client/html-preview-view.tsx','client/native-preview-panel.tsx','client/mp4-stream.ts','client/document-pdf-view.tsx','client/pdf-book.tsx','client/pdf-contents.tsx','client/pdf-layout.ts','client/pdf-sheet.tsx','client/pdf-reader.ts','client/pdf-worker.d.ts','server/pdf-assets.ts','shared/pdf-assets.ts','shared/preview-registry.ts','shared/native-document.ts','server/native-document.ts',"server/organizer/service.ts", "server/organizer/model.ts", "server/organizer/model-queue.ts", "server/organizer/storage.ts", "server/organizer/conversation.ts", "server/backend/production-coverage.ts", "client/session-page.tsx", "client/session-progress.tsx", "shared/session-progress.ts", "client/session-associations-dialog.tsx", "client/session-model-dialog.tsx", "client/session-navigation.ts", "server/organizer/session-service.ts", "server/organizer/session-associations.ts", "server/organizer/session-model.ts", "server/organizer/session-production.ts", "shared/organizer.ts", "ORGANIZER.md", "shared/extensions/project-communications/shared.ts", "shared/extensions/project-communications/service-contract.ts", "client/extensions/project-communications/topics-panel.tsx", "client/extensions/project-communications/topic-row.tsx", "client/extensions/project-communications/topic-basket.tsx", "client/extensions/project-communications/topic-ui.tsx", "client/extensions/project-communications/topic-settings.tsx", "client/use-topics.ts", "client/topic-selection.ts", "server/archive-topics.ts", "server/topic-materials.ts", "shared/extensions/project-communications/topics.ts", "shared/artifact-limits.ts", "client/extensions/project-communications/ui.tsx", "server/communications-connection.ts", "server/extensions.ts", "mcp-gateway.mjs", "shared/request-scheduler.mjs", "server/paseo-endpoint.mjs", "server/backend/observation-records-worker.ts", "server/backend/observation-records.ts", "server/backend/record-catalog.ts", "server/backend/record-paths.ts", "server/backend/derived-json.ts", 'server/backend/prepare-worker.ts', 'server/backend/prepare-tasks.ts', 'server/backend/operation-storage.ts', 'shared/task-state.ts', "package.json"]) {
    if (!contents.includes(required)) throw new Error(`release archive missing runtime entry: ${required}`);
  }
  return archive;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const outputIndex = process.argv.indexOf("--output-dir");
  const outputDir = outputIndex >= 0 ? resolve(process.argv[outputIndex + 1]) : join(root, "dist");
  buildArchive(root, outputDir).then((archive) => console.log(archive)).catch((error) => { console.error(error.message); process.exitCode = 1; });
}
