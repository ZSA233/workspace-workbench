import type { PaseoAgent } from "@getpaseo/client";
export type PlanningState = "plan" | "execute" | "unknown";
export function actualPlanningState(agent: PaseoAgent): PlanningState {
    // Activity and permission presets do not determine planning. Read the host
    // toggle at each mutation boundary; never switch it on the caller's behalf.
    const feature = agent.features?.find((item) => item.id === "plan_mode");
    if (feature?.type !== "toggle" || typeof feature.value !== "boolean")
        return "unknown";
    return feature.value ? "plan" : "execute";
}
