# Workspace 合并与来源会话关联（实验）

默认关闭。此实验提供独立入口，不拦截终端 Git，不改变现有创建、交接、执行、审核、用途或上线统计。来源会话只作为可查询的关联保留，不复制配置、不重写当前会话，也不自动扩大执行或审核范围。

## 开启与关闭

推荐使用 Workbench 自己的配置文件：`$PASEO_HOME/workspace-workbench/experiments.json`。默认 home 对应 `~/.paseo/workspace-workbench/experiments.json`：

```json
{"version":1,"workspaceIntegration":true}
```

设为 `false` 即关闭。插件服务、MCP 网关和 Node worker 在使用边界读取同一份配置；开关变化无需重启宿主。安装新版代码时只重载 `workspace-workbench-paseo` 插件。关闭后刷新 Workbench 面板，已有任务仍可查看、取消和安全清理。损坏、不可读或格式不符的配置按关闭处理。

原环境变量 `WORKBENCH_EXPERIMENTAL_INTEGRATION=1` 继续作为没有该文件时的可选兼容入口。配置文件优先，所以即使已有宿主环境含该变量，也可以只在插件配置中设 `false` 退出实验。不要为了切换实验去重启宿主或修改宿主启动方式。

关闭不会修改项目配置或回退已应用的 Git 提交，原有流程继续可用。

## 界面使用

在原生项目会话的 Workbench 中选择目标 Workspace，打开 `⋯ → 合并与来源记录（实验）`：

1. 新建合并，选择最多 8 个来源 Workspace，点击“准备合并”。只接收创建任务时已提交的版本。
2. 若有冲突，目标目录仍保持原样。可以点击冲突文件编辑 UTF-8 文本并“保存并暂存”，或让当前 Agent 在展示的临时目录处理。二进制、删除、重命名及大文件冲突用 Git 处理。
3. 点击“继续核对”。所有仓库准备好后，在临时目录运行适合此改动的构建／测试；结构核对通过不代表业务验证已通过。
4. 点击“已核验，应用到目标”。插件逐仓库快进应用，逐次重新核验宿主状态、目标实例、分支和工作目录。目标中途变化会暂停，临时解决成果保留；不强行覆盖或隐式重算合并。
5. 完成后，在记录中查看或打开原会话。原会话可保持归档。最后可显式清理干净的临时目录。

代码已经手动合并时，可选择“代码已手动合并，仅核验并关联来源”。首版要求所选来源当前 HEAD 已是目标祖先；不猜测 squash／cherry-pick 的等价来源，也不重复合并。

取消会停止后续步骤，保留已编辑的冲突现场。脏目录、未解决冲突和忽略文件不会被强制清理。多仓库已经应用的部分会明确保留，取消不撤销它们；需要撤销时使用独立的正常 Git 回退。

## MCP 使用

开启后，交互会话及独立执行会话多出一个工具 `workbench_workspace_integrate`；Reviewer 的工具范围不变。所有调用使用原有插件提供的唯一 HTTP MCP 入口。

工具通过 `action` 控制同一个持久化操作：

| action | 用途 |
| --- | --- |
| `start` | 必填 `requestId`、目标 `workspaceId`／`instanceKey` 和 `sources: [{id, instanceKey}]`；可显式选 `repositories` 或设置 `registerOnly` |
| `status` / `list` | 查询任务／当前原生会话的目标记录 |
| `continue` | 在同一个 `operationId` 上继续临时合并和结构核对 |
| `apply` | 每次最多应用一个仓库；先在临时目录完成相关验证，按返回状态继续调用 |
| `cancel` / `cleanup` | 停止后续操作／清理已完成或取消任务的干净临时目录 |
| `read-file` / `write-file` | 使用 `repositoryId`、`path` 读取本任务冲突文件；写入需原 `revision`，单文件最多 512 KiB |
| `history` | 无 `sourceAgentId` 返回来源索引；指定已关联 ID 后分页读公开历史，支持 `limit`／`cursor` |

`start` 很快返回 `operationId`，后台准备不会挂住 MCP 等待冲突。请求超时后，按原 `requestId` 重试同一输入取得原操作，再查询状态；不创建新的合并。插件重启不会自动重放 Git，需查询后明确继续。

关闭开关后工具不出现在新工具列表中，但已知工具名仍接受上述只读及取消／清理动作，便于处理之前的任务。不会向旧工具或全局提示词注入新的必经流程。

## 边界与记录

- 首版覆盖同一项目中已配置的平铺 managed Workspace；不隐式添加目标仓库，不处理 Gitlink。其他布局继续使用原有 Git 流程。
- 目标须无未提交修改、无未完成 Git 操作、无正在执行的工作区任务／审核。这个要求只检查显式实验操作，不新增旧流程限制。
- 关联记录保存来源 Workspace 实例、已核验的来源会话 ID、每仓库固定提交及接收结果。当前上下文、标题、权限、初始 worker 意图、需求来源和审核结论均不迁移。
- 会话历史只允许从本次已登记来源读取；分页返回公开消息及简短工具元数据，不返回隐藏推理或工具原始输入输出。已归档会话可以读取；已删除或宿主不再提供历史时显示不可用，不重建或唤醒它。
- 临时目录、操作日志和提交保留引用由插件单独管理：`stateRoot/experimental-integrations/` 与 Git 的 `refs/workbench/integrations/`。完成后清理 worktree，记录和提交引用继续保留以便追溯。
- 多仓库应用不是跨仓库原子事务。每步写日志，部分完成不伪装成全成功，也不自动回退用户提交。

## 验证

```sh
npm --prefix paseo-plugin run typecheck
node --experimental-strip-types --test paseo-plugin/tests/workspace-integration.test.ts paseo-plugin/tests/integration-transport.test.ts
npm --prefix paseo-plugin test
node paseo-plugin/scripts/verify-live.mjs
node paseo-plugin/scripts/verify-integration-ui.mjs
```

后两个脚本使用独立 Paseo home、项目注册表和临时 Git 仓库。界面脚本启用实验，使用实际插件、真实 Git 和本地 Codex 协议 fixture，不调用模型；浏览器窄屏检查不等同于 Pocket／手机真机证据。
