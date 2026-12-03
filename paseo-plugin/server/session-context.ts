import type { PaseoApi } from "@getpaseo/client";
import type { queryObserver } from "./observer.ts";
export type AgentContext = {
    paseo: PaseoApi;
    pluginPaseo?: PaseoApi;
    query?: typeof queryObserver;
};
