import { writeFile } from "node:fs/promises";
import ts from "typescript";
import { compact, optionalTab } from "./optional-tab.mjs";
import { find, named } from "./source-tree.mjs";

// The + menu bypasses the plugin's openPanel / workspaceLayout.open command.
// Only adapt the known explicit create branch. Never change manifest policy.
const { load, skip } = optionalTab("workbench-open");
const dir = "workspace/screen-model/internal/";
const { file, fn, one, insert, finish } = await load(dir + "create-commands.ts");
const factory = fn("createWorkspaceCreateCommands");
const launch = one(find(factory, n => ts.isMethodDeclaration(n) && named(n.name, "launch")), "launcher");
const open = one(find(launch, n => ts.isFunctionDeclaration(n) && named(n.name, "openTarget")), "target opener");
const steps = open.body?.statements;
if (steps?.length !== 2 ||
    compact(steps[0]) !== 'if(destination.kind==="replace"){commands.tabs.replace(destination.tabId,target);return;}' ||
    compact(steps[1]) !== 'commands.tabs.create(target,{placement:paneLocalPlacement(destination.paneId)});' ||
    !compact(launch).includes('if(selection.kind==="target"){openTarget(selection.target);return;}')) {
  skip("already adapted or upstream launcher changed");
}
const actions = await load(dir + "commands.ts");
const method = name => actions.one(find(actions.tree, n => ts.isMethodDeclaration(n) &&
  named(n.name, name) && n.parent.parent && ts.isVariableDeclaration(n.parent.parent) &&
  named(n.parent.parent.name, "tabs")), "tabs." + name);
if (!compact(method("open")).includes('intent:"reveal"') || !compact(method("create")).includes('intent:"new"')) {
  skip("upstream tab intent policy");
}
actions.requireImport("@/stores/workspace-layout-store", "selectExplorerSidebarPaneId");
if (!named(factory.parameters[0]?.name, "context") ||
    !compact(actions.tree).includes("selectExplorerSidebarPaneId(host.layout.getState(),workspaceKey)")) {
  skip("unknown Explorer resolution");
}
insert(0, 'import { selectExplorerSidebarPaneId as wwExplorerPane } from "@/stores/workspace-layout-store";\n');
insert(steps[1].getStart(), `if (destination.kind === "open" && destination.paneId &&
            target.kind === "plugin" && target.pluginId === "workspace-workbench-paseo" &&
            target.panelId === "workspace-workbench-workspace" && target.context === "workspace" &&
            target.params === undefined && target.identityKey === undefined &&
            destination.paneId === wwExplorerPane(context.host.layout.getState(), context.workspaceKey)) {
          commands.tabs.open(target, { placement: paneLocalPlacement(destination.paneId) });
          return;
        }
        `);
await writeFile(file, finish());
console.log("[tabs:workbench-open] applied");
