import { z } from "zod";
export const materialKindSchema = z.enum(["file", "document", "prototype", "image", "pdf"]);
export type MaterialKind = z.infer<typeof materialKindSchema>;
/**
 * A reference is intentionally metadata-only. Binary content is registered in
 * the Workbench artifact store and is addressed by assetId, never persisted in
 * a prompt as base64.
 */
export const materialReferenceSchema = z.object({
    id: z.string().trim().min(1),
    kind: materialKindSchema.default("file"),
    title: z.string().trim().min(1).optional(),
    purpose: z.string().trim().min(1).optional(),
    required: z.boolean().default(true),
    reading: z.string().max(4096).optional(),
    readableAlternativeIds: z.array(z.string().min(1)).max(20).optional(),
    repositoryId: z.string().trim().min(1).optional(),
    path: z.string().trim().min(1).optional(),
    assetId: z.string().trim().min(1).optional(),
    mimeType: z.string().trim().min(1).optional(),
}).superRefine((value, ctx) => {
    const hasPath = Boolean(value.path);
    const hasAsset = Boolean(value.assetId);
    if (hasPath === hasAsset) {
        ctx.addIssue({ code: "custom", path: ["path"], message: "exactly one of path or assetId is required" });
    }
    if (value.repositoryId && !hasPath) {
        ctx.addIssue({ code: "custom", path: ["repositoryId"], message: "repositoryId requires path" });
    }
});
export type MaterialReference = z.output<typeof materialReferenceSchema>;
