import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const observerMethods = [
  'cache.list', 'cache.scan', 'cache.task', 'cache.cleanup',
  "files.request", "html.preview",
  "notes.read", "notes.write", "notes.feedback", "notes.manage",
  "observer.health",
  "observer.versions",
  "observer.reload",
  "workspace.list",
  "workspace.skill-targets",
  "workspace.activity",
  "workspace.git-status",
  "workspace.tests",
  "workspace.detail",
  "workspace.identify",
  "workspace.runtime",
  "workspace.environment",
  "workspace.operation.status",
  'workflow.settings.get', 'workflow.settings.save', 'workspace.usage.get', 'workspace.usage.save',
  "workspace.create",
  "workspace.orphan.preview",
  "workspace.orphan.adopt",
  "workspace.addRepositories",
  "workspace.prepare",
  "workspace.prepare.task",
  "workspace.cleanup",
  "workspace.remove",
  "workspace.restore",
  "workspace.delete",
  "main.repositories.list",
  "main.repositories.save",
  "linked.workspaces.list",
  "linked.workspace.preview",
  "linked.workspaces.save",
  "repository.summary",
  "repository.compare",
  "organizer.materials",
  "organizer.versions",
  "repository.fetch",
  "observer.refresh",
  "repository.graph",
  "repository.changes",
  "repository.diff",
  "repository.diff.read",
] as const;

export const observerMethod = z.enum(observerMethods);
export const observerResponse = z.object({
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }).optional(),
});

export const observerQuery = defineRpc({
  name: "workspace.workbench.query",
  input: z.object({ method: observerMethod, params: z.record(z.string(), z.unknown()).default({}), projectConfig: z.string().optional(), directory: z.string().optional(), io:z.object({source:z.enum(['git','files','sessions','topics','space','workspace','mcp','setup']),trigger:z.enum(['open','focus','manual','selection','mutation','task','event','unknown'])}).optional() }),
  output: observerResponse,
});

export type ObserverMethod = z.infer<typeof observerMethod>;
export type ObserverResponse = z.infer<typeof observerResponse>;
