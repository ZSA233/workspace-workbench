import { defineSettings, settingsRpc } from "@getpaseo/plugin";
import { z } from "zod";

const sectionPreference = z.object({
  collapsed: z.boolean(),
  height: z.number().int().min(72).max(600).nullable(),
});

const sectionLayout = z.object({
  repositories: sectionPreference,
  graph: sectionPreference,
  changes: sectionPreference,
});

const reviewMode = z.enum(["split", "unified"]);

/** Host-scoped UI preferences; no repository paths or observation data live here. */
export const observerSettings = defineSettings({
  id: "workspace-workbench",
  scope: "host",
  version: 4,
  schema: z.object({
    selectedWorkspaceByPaseoWorkspace: z.record(z.string(), z.string()).default({}),
    sectionLayoutByPaseoWorkspace: z.record(z.string(), sectionLayout).default({}),
    lastProjectByHost: z.record(z.string(), z.string()).default({}),
    workspaceViewByScope: z.record(z.string(), z.enum(['list', 'tree'])).default({}),
    diffDisplay: z.object({fontSize: z.number().refine(value => [12,14,16,18].includes(value)).default(14), wrap: z.boolean().default(false)}).default({fontSize:14,wrap:false}),
    productionBranches: z.record(z.string(), z.string()).default({}),
    changeFileDisplayByProject: z.record(z.string(), z.enum(['all', 'dim', 'hide'])).default({}),
    testFileRulesByProject: z.record(z.string(), z.object({
      disabledPresets: z.array(z.string()).default([]),
      testPatterns: z.array(z.string()).default([]),
      normalPatterns: z.array(z.string()).default([]),
    })).default({}),
    reviewModeByPaseoWorkspace: z.record(z.string(), reviewMode).default({}),
    overviewFields: z.array(z.enum(['repositories', 'purpose', 'branch'])).max(3).optional(),
  }).catchall(z.json()),
  migrate: (values) => {
    const previous = values && typeof values === "object" ? values as Record<string, unknown> : {};
    return {
      ...previous,
      selectedWorkspaceByPaseoWorkspace: previous.selectedWorkspaceByPaseoWorkspace || {},
      sectionLayoutByPaseoWorkspace: previous.sectionLayoutByPaseoWorkspace || {},
      lastProjectByHost: previous.lastProjectByHost || {},
      reviewModeByPaseoWorkspace: previous.reviewModeByPaseoWorkspace || {},
    };
  },
});

export const observerSettingsRpc = settingsRpc(observerSettings.id);

export type ObserverSettingsValues = z.infer<typeof observerSettings.schema>;
