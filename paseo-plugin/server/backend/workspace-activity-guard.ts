import { WorkbenchError } from "./storage.ts";
type Dependencies = {
    preparationActive: (id: string) => boolean;
};
export class WorkspaceActivity {
    private deps: Dependencies;
    constructor(deps: Dependencies) { this.deps = deps; }
    assertIdle(id: string) {
        if (this.deps.preparationActive(id))
            throw new WorkbenchError("workspace_task_active", "Runtime preparation is active");
    }
}
