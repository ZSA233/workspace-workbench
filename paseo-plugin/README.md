# Workspace Workbench Paseo 插件

默认关闭的 Workspace 合并及来源会话关联实验，见 [实验开关与使用说明](INTEGRATION-EXPERIMENT.md)。现有流程无需开启该实验。

插件把 Workspace Workbench 放在 Paseo Explorer 中。普通用户不需要单独启动服务；插件
使用 Node.js 22.14+ 统一管理各项目的 TypeScript 后端，并在重载或卸载时回收属于自己的
后端进程和 socket。

Paseo Web 0.13 的 Explorer 使用官方插件面板入口。在右侧“＋”中选择 Workspace Workbench，即可添加工作台标签；普通浏览器和 Pocket 使用相同注册。面板复用插件已有 RPC 和缓存，不依赖 Pocket 侧栏 SDK。

## 会话与标题维护

“会话”展示当前 PASEO 会话关联的工作区。点击活动项进入 Git，点击已回收项查看摘要和保留提交。0.29 改为在打开、回到前台和手动刷新时按需核对当前范围。缓存到期、回合结束和插件重载不启动后台扫描。关联和配置保留，已选择的标题维护也只随当前会话的使用触发。文件、预览、下载与手动 Git 操作继续使用。模型配置位于原有 `⋯` 菜单，详见 [使用说明](ORGANIZER.md)。

## 工作区测试

工作区首次收到兼容报告后，在 Git 页刷新即可看到「测试」。需要始终显示入口的项目可在项目配置将 `observations.tests.enabled` 设为 `true`，设为 `false` 则停用读取。详见[项目接入与统计口径](../docs/design/workspace-test-observation.md)。

点击运行色块或任务行可查看失败样本、会话、退出码和来源。会话概览中的最近运行也可直达此页。项目复核、变更测试和选测范围按上报内容显示。未上报的命令没有可供核实的执行证据。

## Workbench 胶囊

当前聊天输入框旁只有一个 Workbench 胶囊。电脑点击后显示小概览浮层，手机网页使用宿主底部卡片，保留聊天上下文。默认显示当前所选工作区的名称、仓库数和用途；`···` 可调整仓库数、用途与分支的显示，未记录的值明确标注。底部“打开 Workbench →”进入同一会话的完整工作台。

胶囊收起时不读取状态，展开时读取当前项目的已有状态，可手动刷新，不增加轮询。无法确认当前会话或项目时不借用其他会话的数据。原生 Android/iOS 缺少焦点会话接口，继续保留原有入口，明确打开当前会话的 Workbench 后才按需启用单个胶囊，不全局订阅会话列表。原生设备尚需实机验证。

旁边的 Git `+/-` 是宿主自带显示；当前 SDK 没有关闭接口，插件不修改全局宿主文件。

## 会话文件下载

电脑或手机浏览器中打开 PASEO 原生文件预览后，Workbench 的“文件”Tab 自动选中对应文件，点击工具栏“↓ 下载”即可保存。可浏览的文件同时自动定位并高亮；选择按主机和会话隔离，手动换选优先，详见 [文件工作台说明](FILES.md)。

文件树支持多选后“发送到钉钉”，复用已有通讯服务连接，直接由服务端传输文件；
可选择群或人员、确认发送身份并恢复逐文件回执，见[钉钉文件发送](OUTBOUND-FILES.md)。

## 工具与技能

「Skills → Communications 技能库」可查看固定版本的说明、账号和资源，以及每个工具是只读、提交草稿还是直接写入。安装和重新授权时以预览的权限范围为准。发布新版本后，需要在区域内显式选择更新。服务变更了资源时，先核对新的权限再重新授权。

「写入与草稿」显示待处理和近期完成的操作。用原请求查回执。草稿可查看、编辑和保存，确认发布或放弃时会核对原版本和内容摘要。收到草稿不代表发布成功。遇到未知写入，换会话后仍应核对原请求，不能换 ID 重投。

「Skills → 内置技能 → 钉钉文档与文件」复用 Communications 已授权的来源。首次安装默认只读。在「区域设置」中可以设置默认文件夹链接，或允许执行模式下的直接写入。启用范围是当前区域，现有和新建的 Workspace 共用同一个根目录包。配置变更后重新打开已有会话。

上传会创建新文件。同步会先保存恢复点，再用本地 Markdown 覆盖同一链接的正文。追加保留现有正文。按版本编辑使用结构化文档和预期修订号。

边界及兼容接口见[项目能力设计](../docs/design/project-dingtalk-resources.md)，调用说明见[技能参考](skill-packages/dingtalk-resources/references/resources.md)。

## 安装

```sh
paseo plugin install https://github.com/ZSA233/workspace-workbench.git \
  --path paseo-plugin \
  --ref stable \
  --id workspace-workbench-paseo \
  --json
paseo plugin update workspace-workbench-paseo --ref stable --json
```

开发版本使用 `--ref main`。本地开发可以安装插件目录：

```sh
paseo plugin install /path/to/workspace-workbench/paseo-plugin --json
paseo plugin reload workspace-workbench-paseo --json
```

首次使用时在 Paseo 的“设置 → 插件”中启用插件，从当前工作区的“＋”菜单打开 Workbench。
打开没有项目配置的目录后，插件会自动扫描并列出可用仓库；确认后生成
`.workspace-workbench/project.json`，并自动登记项目、准备配置和启动后端。目录本身不是
Git 仓库时也支持发现下方多个仓库并一起选择，默认向下扫描三层。用户不需要编辑 JSON、
维护项目注册表或手动创建 worktree。
如果同一源码根目录已有登记的项目配置，向导会打开该项目，不再生成第二份配置或覆盖其仓库清单。
全局入口没有当前工作区上下文，需要手动选择已登记项目；无法读取工作区目录时，插件不会
自动打开其他项目。

## 观察时序

项目配置中的 `limits.gitTimeoutSeconds` 是单条 Git 命令预算；观察总预算会自动使用它加
5 秒余量。也可以设置 `limits.observationTimeoutSeconds`，但不能低于这个派生下限，否则
配置会明确报告 `config_invalid`。摘要、历史图和 diff 使用事件版本缓存，不再因
`cacheTtlSeconds` 到期而完整扫描。进入或回到可见页面、切换范围及手动刷新时，核对当前使用范围；重叠事件和在途请求合并。普通 Git、预览和文件装饰不打开递归仓库监听，也不定时核对。正在执行的有限任务才查询完成状态，结束或离开后停止。原有刷新图标用颜色和转圈表示状态，点击直接刷新，不插入额外说明行。
摘要不计算 numstat，增删行数由 Changes 按需加载。观察总预算、Unix socket bridge 和面板刷新等待
会从同一份策略依次派生传输余量，因此调整 Git 超时后不会留下不一致的下游超时。

## 添加仓库

这里分为两个动作：

1. **自动发现**：初始化向导扫描 Git 根目录和嵌套仓库，或非 Git 目录下的仓库，供用户确认项目配置范围。
2. **加入已有 Workspace**：在 Workspace 面板点击“添加仓库”后，插件自动列出项目配置
   中尚未加入当前 Workspace 的仓库。用户确认仓库和 base ref，系统自动创建隔离分支、
   更新 manifest、准备运行时并记录逐库结果。

主工作区的“选择仓库”只调整观察范围，不修改上述 Workspace 创建目录。
发现过程不按 `secrets`、`node_modules`、隐藏目录等名称自动排除仓库；只有项目明确配置的
`discovery.exclude` 会按名称排除。Git 元数据、实际状态和 worktree 生成目录按路径避开。
扫描达到时间或目录预算时，界面显示“扫描未完成”和已找到的候选；调整项目的扫描根目录、
深度或显式排除项后可重新扫描。

加入已有 Workspace 由用户明确选择范围。原生会话使用中的范围不会自动扩大；失败后可以用相同选择重试，已完成的 worktree 不会重复创建。
base ref 默认使用源码当前 `HEAD`，需要时可以展开设置。

## Gitlink 工作区

项目中的外层 Git 仓库如果用 gitlink 固定子仓提交，可在“选择 Gitlink 工作区”中勾选。
它会作为一个只读的聚合 Workspace 出现：外层仓库和每个子仓各有独立的 Git 状态、提交图
和 diff；“子仓指针”同时展示外层提交、暂存区及子仓当前 HEAD。子仓未提交的文件修改
只在子仓中显示，不会重复计为外层代码变更。子仓缺失或未初始化时保留对应行并显示问题。

新建时可选择已勾选的外层仓库。插件从外层基准提交读取 gitlink SHA，在嵌套目录中为
外层和全部子仓创建同名分支；子仓基准默认是外层固定的 SHA，可显式覆盖。创建只使用本地
已有 Git 对象，不自动 fetch、stage 或 commit。子仓提交后，外层指针差异会显示出来，
由开发者决定何时暂存和提交外层仓库。Gitlink 模式的记录留在插件状态目录，不往外层
工作树添加 manifest。干净工作区按子仓到外层顺序清理；任何用户修改或新增提交都阻止
清理并保留现场。普通平铺 Workspace 的流程保持原样。

## 接管没有记录的工作区

Workbench 会在配置的 `treesRoot` 下列出有 Git worktree、却没有有效 Workspace 记录的
直接子目录，并在选择器中标为“待认领”。打开候选后才核验各仓库的 Git 身份、当前 HEAD、
分支和修改；额外文件与旧元数据会提示为清理前需要处理的问题。确认接管前可以为处于
detached HEAD 的子仓逐个选择是否从当前提交创建分支。选择保持 detached 也可接管，
但后续提交可能没有分支引用。
未写入项目仓库注册表的源仓库也会通过 Git 的 worktree 登记关系识别；接管不会改写
项目注册表。若个别子仓仍无法确认源位置，可以接管已确认的仓库，未确认目录会原样保留并
在预览中提示，清理整个 Workspace 前仍须处理它。

认领记录使用兼容的 schema-v1 格式，标记 `origin: adopted` 并单独保存认领时的 HEAD。
原始创建基线、时间和请求不会被猜测。旧记录若无效，原文件会先备份到项目状态目录。
认领后可使用普通 Workspace 的 Git、文件和原生会话入口。清理会重新检查身份、修改与
认领时 HEAD；detached 提交在移除 worktree 前保存到明确的 Git 引用，预览会列出引用。
任何新增提交、修改或未知容器文件仍会阻止清理。

## Git Workspace 与原生会话

`workbench_workspace_create` 只创建或复用 Git worktree，不创建 Agent。结果不确定时，使用原 `requestId` 作为 `operationId` 调用 `workbench_workspace_operation_status`。`workbench_workspace_add_repositories` 幂等补充选定仓库。创建会话与继续会话使用 Paseo 原生入口。

Workbench 已退役自动发“继续”、审核集、自动审核/修复、Reviewer、执行报告、自有任务交接及执行会话控制。原生重试与手动继续不变；旧任务、审核、权限配置和磁盘历史不擦除、不恢复。独立话题/需求资料选择与投递继续保留。

Android 的 Workbench 目录仍按打开页面的需求读取，不为普通聊天启动全局监听。

平铺 Workspace 的 `repositories` 接受已启用仓库的配置 ID、路径或唯一显示名，精确 ID 优先。
`baseRefs` 的键在已选仓库中解析，值是 Git ref。遇到同名仓库，可以在两个字段中使用同一个
绝对源仓库路径。例如，以下参数只为 `h5/compose` 创建 worktree。

```json
{
  "name": "fix-h5-compose",
  "repositories": ["/path/to/project/h5/compose"],
  "baseRefs": { "/path/to/project/h5/compose": "HEAD" }
}
```

创建在仓库校验阶段被拒绝时还没有操作记录，查询会返回 `operation_not_found`。收到这类
校验错误后，修正参数再提交。遇到超时或断线、创建结果不确定时，先用原 `requestId` 作为
`operationId` 查询。恢复同一次创建时沿用原请求 ID 和原参数。

项目关联 Workbench 后，Paseo 交互式会话默认自动获得项目上下文和独立的 MCP 身份，无需配置
`agent.provider`、桥接脚本或 Token。Workbench 只提供插件级共享 HTTP MCP 网关，
不再提供 stdio MCP 入口。需要关闭自动注入时，在 `agent.bridge` 中显式设置
`autoInject: false`。旧 worker/Reviewer 凭据只可检查连接，不能获得交互式工具。
同一原生会话只保留一套 Workbench 工具。旧项目 `.codex/config.toml` 中能确认属于本项目的
Workbench stdio 配置会备份后停用，其他服务和注释保留；不要再手工添加第二个兼容入口。
外部客户端同样使用 HTTP；发布包不再包含 stdio 启动脚本或分发器。备份与迁移规则见
[MCP 会话入口维护](../docs/design/mcp-session-ownership.md)。
支持会话打开时注入 MCP 的宿主还会在恢复已有会话时补齐缺失身份。插件更新后继续同一会话，
宿主在下一轮开始前自动更新运行连接，保留会话 ID、历史和模式；不会打断正在执行的一轮。

网关按插件进程单例运行。每个 Paseo home 首次分配的回环端口及密钥保存在插件状态目录；
插件 reload 和网关崩溃恢复继续使用同一地址。新一代只等待已验证的旧网关释放端口，
未知进程占用时报告错误并重试原端口，不会静默改用新端口或终止未知进程。插件只关闭
自己拥有的网关；已有共享 HTTP Agent 的下一次调用可以连接到新一代网关。
`/health` 只检查 HTTP 存活，带网关密钥的 `/ready` 还会检查 Paseo 连接和插件 RPC；
MCP 注入不等待后端就绪，以免暂时故障阻止宿主创建会话，实际调用分别检查连接和身份。
`workbench_connection_status` 可在没有项目上下文时查看这三个连接阶段，并单独标明请求是否
携带项目及会话 Token，并核验 token 对应的精确项目／会话身份；连接正常不代表身份已验证。缺少身份时不会派发备注写入，也不会误报为
可通过反复检查连接解决。旧版本已经启动的 stdio 进程需要随原会话正常重开退出；
停用旧配置不会中断正在执行的一轮。

出现连接、刷新或 Android 入口异常时，可以调用只读诊断接口
`workspace.workbench.diagnostics`（或轻量的 `workspace.workbench.mcp.status`），也可以在插件状态目录查看最近的脱敏 JSONL 事件。诊断会显示插件
generation、网关 PID/端口、活动请求、租约、超时和清理失败；不会保存 token、凭证、文件内容或
资料正文。

项目仓库可以声明 Go、Python 或 Node 运行时。这里的 Python 是业务项目的可选运行时，
Workbench 后端自身不再启动或下载 Python。

运行时安装数据由项目共享，保存在 `stateRoot/toolchains/mise`；`mise`、Go、pip 和 npm
缓存位于项目 `cache.root/workspaces/<Workspace ID>` 下，主工作区使用 `main`。
准备工具链、本地执行和原生会话都会使用这些路径，不会把缓存写到源码仓库。
已有缓存不自动迁移或删除；目录不可写时会报告错误。

固定版本或离线安装可使用 GitHub Release 压缩包。压缩包包含 Node 后端源码，不包含项目
配置、Workspace 记录、缓存、socket、Agent 绑定或 secret。

## 连接超时排查

MCP 每次工具调用建立独立连接，总预算 55 秒，包含排队；只有短只读查询使用 6 秒预算，
Workspace 创建和添加仓库使用完整预算。连接最多 8 秒，预留
1 秒清理，RPC 使用剩余预算。最多 4 个活动调用、16 个排队调用；ping 和取消通知
独立处理。取消和 stdin 关闭会回收本次连接，清理异常记入诊断而不覆盖执行结果。
连接阶段失败不会发送业务请求；RPC 超时则不代表
服务端操作已撤销，必须沿用原 requestId 查询状态，不能创建新身份盲目重试。
连接清理失败不能覆盖已经收到的成功结果或原始错误。
创建和提交工具若未传 `requestId`，会从项目与规范化输入生成稳定身份。调用结果不确定时，
先用返回的身份查询状态，再用同一身份重试；不要改用新身份或手工建立 worktree。

`running` 只表示插件进程存在。排查时分别检查 Paseo RPC、后端
`observer.health` 的 `activeRequests`/`closing` 和 Paseo daemon 日志。
`session_caller_not_coordinator` 是会话授权错误；材料类型或路径错误也是校验失败，
都不应通过反复重载修复。多个 MCP 进程可能分别属于不同活动会话，不能批量终止。

普通平铺多仓 Workspace 的容器本身不是 Git 仓库；Gitlink 模式则保留外层 Git worktree，
并在其中放置各子仓 worktree。若平铺容器位于另一个 Git 仓库之下，Paseo 的
Git watcher/reconciliation 可能向上发现外层仓库并重复扫描；用
`git -C <workspace-container> rev-parse --show-toplevel` 确认扫描对象，再检查
宿主日志中的 `git status --porcelain` 超时。这与 Workbench 后端健康检查是不同链路。
不要为消除扫描而删除外层 `.git` 或给容器初始化新的 Git 仓库。

插件提供单个稳定 HTTP MCP，升级迁移并替换其拥有的旧配置。更新后需核对既有会话的连接身份与当前实现；见 [MCP 所有权](../docs/design/mcp-session-ownership.md)。

详细设计、兼容边界和验证命令见 [观察与传输链路](../docs/observation-and-transport.md)。

无头浏览器验收可运行 `npm --prefix paseo-plugin run test:plugin-ui`；首次使用先执行
`npm --prefix paseo-plugin exec -- playwright install chromium`。测试会启动隔离的
真实 Paseo 页面。当前刷新机制的专用验收为 `node --experimental-strip-types paseo-plugin/scripts/verify-demand-observation.mjs`，截图与报告默认写入 `/tmp/workbench-demand-proof-*`。
工作区目录识别和非 Git 多仓初始化的专项验收可运行
`node paseo-plugin/scripts/verify-workspace-routing-ui.mjs`；该脚本使用隔离的 Paseo home、
项目注册表和临时仓库，不会重载用户正在使用的插件。

## Session tools and project caches

Repository `mise.toml` (or `.mise.toml`) is the primary declaration for supported
Go, Node and Python numeric versions. Repositories without a manifest use legacy `toolchain.repositories` declarations. Other mise tools are reported as unmanaged; Workbench does
not execute project TOML environment directives. A conflicting declaration is
reported with its source instead of selecting two versions independently.

Ordinary Agent creation, interactive session opening and
local CLI execution share this resolver. Ready tools and cache paths are startup
defaults. User environment overrides remain effective. Missing tools use the
existing durable preparation operation; they do not block ordinary Agent creation.
Preparation success and actual executable version are separate checks. A pending
or failed preparation does not prove that a bare command uses the required version.
Project build/test entry points must verify that version before execution.

These defaults do not grant exclusive Workspace access. An ordinary session can
operate in multiple Workspaces. Shell directory changes do not reconfigure an
already running process: use the project's standard mise or command entry point
when tool requirements differ. No global shell configuration is changed.

Opt in to cache sharing with `"cache": { "scope": "project" }`. The default remains
`workspace`. Project caches share dependency data and compatible compiler entries;
source files, build outputs, logs and running state remain in their original scopes.
Optional `toolchain.miseDataRoot` selects an existing shared mise installation directory outside source/worktrees; the historical private installation default remains compatible. Historical caches are neither moved nor removed. Docker builder caches are separate
from host compiler caches.

Package caches include uv even when the selected task only declares another
tool. New Codex sessions receive access to the verified cache directory through
the host's existing writable-root option. Source directories and mise's installed
tool directory are not added. Explicit read-only/full-access presets, planning
state, network policy and caller roots remain unchanged. Caller-provided descriptor
files or cache overrides do not authorize additional paths.

The internal `workspace.environment` response and `WORKBENCH_ENVIRONMENT_FILE`
expose the public `workspace.workbench.environment/v1` description: configuration
identity, declaration sources, preparation state, verified tool versions, executable
path entries and cache variables. `prepare: false` only inspects. Consumers should
use this description or inherited variables, never private runtime records or
storage layout. The descriptor is not an authorization token and contains no
secrets. It is refreshed on a new session/open operation; existing processes retain
their own environment.

## Workspace sources

The selector automatically shows a collapsible tree when creation bases identify
one parent Workspace. Independent Workspaces stay as ordinary rows. Search retains
ancestor context; "Select group" includes only eligible matches in the current
filter, including collapsed descendants. Deleting a parent does not cascade.

Creation resolves actual Git references and matches local branch ownership within
the registered project. All selected repositories must identify the same unique
Workspace. A shared commit, a common main branch, ambiguous ownership or mixed
sources do not establish a parent. The resulting identity and resolved SHAs are
journaled before Git mutations and reused during recovery, even if the parent moves.
Existing records with saved base branches use metadata-only matching and require
the parent record to predate the child; a newer same-name Workspace cannot adopt
an old child. No Git history scan or record rewrite runs while browsing the list.

The optional `parentWorkspaceId` on create remains a shortcut
for creating directly from a flat Workspace's committed HEADs. Omitted repositories
use its scope; explicit `baseRefs` retain configured-source Git reference semantics.
Uncommitted files are not copied. Creation journals freeze repository scope. `sourceWorkspaceId` retains its separate Gitlink meaning; do not
provide both fields. Neither field binds a session exclusively to a Workspace.

Provenance uses optional schema-v1 fields and immutable creation identities. Old
records and their unknown fields remain readable. Sources are captured by creation;
the UI does not require manual classification or display an unclassified category.

### Creator filtering

Workspace records optionally retain their creator session. Every panel entry
provides **Creator session**, combined with search and active/history filters.
When the host supplies an explicit current session it is offered as a shortcut;
workspace and global entries can select any creator recorded in the project. Creation attribution is independent of execution bindings and parent
Workspace provenance. Retries and later sessions do not replace the creator;
legacy records without attribution remain visible in the full list.

## Git 变更栏

点击提交可查看该次提交的文件。收起后，变更栏保留文件数和增删行数。筛选隐藏部分文件时，仅显示匹配数与总数。点击摘要可在原位置继续浏览。点选另一条提交只会在当前面板展开列表，已保存的折叠偏好不变。

## 改动说明

Agent 可为固定比较范围批量提交修改原因、需求依据和行为变化，在文件列表及 Diff 中查看；疑问保存在本地并可复制给当前会话。使用方式与边界见 [CHANGE-NOTES.md](CHANGE-NOTES.md)。

## Compare 连续阅读

在 Compare 的文件列表点击文件，会在主区域打开固定 SHA 范围的「整组差异」并定位到该文件。文件筛选同时作用于导航列表和连续阅读，固定 SHA 比较身份与原始改动范围保持完整。每个文件标题可折叠，也可「单独打开」到原有文件标签。单提交和未提交变化仍使用单文件阅读。

变化文件标题栏保留说明入口、文件数、单个树形／列表切换按钮和「…」。在「…」的集中浮层中，可设置包含／排除路径、文字／路径模式、测试文件显示方式及说明状态；修改即时生效，不增加常驻搜索行。说明图标进入同一浮层的说明状态选项。

测试文件首次默认弱化：文件名与连续 Diff 标题使用次要颜色并显示「测试」标记，代码、变化状态及增删行颜色保持可读。也可选择全部显示或隐藏；隐藏项不参与连续阅读及文件导航，已经单独打开的文件标签仍可查看。无匹配结果时可清除筛选并显示全部。

显示方式及项目识别规则仅保存在本机当前项目，同项目各 Workspace 和比较入口共用；包含／排除及说明状态按 Workspace、仓库及提交／比较上下文保留会话状态，重新加载页面后不恢复搜索。项目识别规则支持启停 Go、Python、JS／TS、Java／Kotlin 预设，追加测试路径规则，以及优先按普通文件显示的例外。无法确定的文件正常显示；名称中的 `test` 子串不会单独触发分类，测试数据、快照和示例不因关联名称而自动隐藏。

文字模式对新旧路径做不区分大小写的包含匹配；路径模式按大小写支持 `*`、`**`、`?`，其中 `**` 独占一级目录且可匹配零级或多级目录。无 `/` 的规则匹配任意层文件名，有 `/` 则匹配仓库相对路径。包含与排除同时生效，排除优先；测试分类按重命名后的新路径判断。无效规则会提示并保留上次有效结果。识别及筛选使用已有改动路径，不额外扫描目录，不改变选定 Git 比较范围。

默认显示修改前后各 3 行上下文。省略区可逐次展开 20 行或展开该段；点击文件路径可展开／收起当前文件的全部上下文。补充内容来自固定版本的 Git blob，不读取当前工作树；二进制、子模块、截断补丁及超出文件字节限制的内容保持明确提示。

整组使用一个虚拟列表，优先读取可见文件及前后各一个文件，正文／上下文最多同时读取两个任务。上下文响应最多 200 行、64KiB，仍受项目 `maxDiffBytes` 限制；非活动正文缓存预算为 8MiB。说明继续使用原补丁身份，展开不会修改说明的定位依据。

验证入口：`node paseo-plugin/scripts/verify-continuous-diff-ui.mjs`。它创建隔离 Paseo 宿主、项目及通用 Git 样本，覆盖连续阅读、上下文、说明跳转、失败／迟到响应、缓存切换和响应式布局；不会重载日常插件。网页验证不能替代 Android/iOS 原生设备验收。

Diff 右侧概览支持点击色块定位修改、点击空白轨道定位文档，以及抓住滑块连续拖动；鼠标移出轨道后仍可继续拖动。操作区在桌面为 24px、原生端为 44px，内部色条保持细线外观。聚焦后可用方向键、Page Up／Down、Home／End，Esc 结束拖动。拖动期间暂存新内容与行高变化，松手后保持代码锚点并更新布局。

滚动像素位置由独立信号更新，文档与布局按内容变化缓存。`scripts/verify-diff-scroll-ui.mjs` 使用隔离宿主和临时源码副本记录 200 文件／20,000 行样本、长文件及稳定内容滚动的帧耗时、长任务、挂载行数与重建次数；诊断计数仅注入临时副本，不进入生产插件。原生手势模拟与真实设备性能验收分别记录。

## Workspace 文件工作台

在当前 Workspace 选择器下打开「文件」Tab，可拖拽上传文件和目录、操作远程文件树并查看独立传输队列。支持跨空间复制粘贴、ZIP64 下载与持久任务恢复。使用、平台保存能力与清理规则见 [FILES.md](FILES.md)。

## 缓存与空间

工作区入口保留两行。第一行显示工作区名称和下拉箭头，第二行显示仓库数、工作分支或状态。悬停或长按可查看详情。下拉列表浮在当前页上方，点击外部或按 Esc 收起。
Workspace 选择器默认列表视图，按最近提交倒序排列，主工作区参与相同排序。滚动后补齐提交时间不会打乱当前行，主动刷新、切换筛选或重新展开时恢复最新排序。
可切换来源层级视图，按组内最新提交排序，累计缩进最多 24px。视图选择沿用宿主设置保存。
选择“需关注”“有变更”或“未推送”后可点“核对”。检查只覆盖当前创建会话筛选和搜索词命中的活动工作区，允许停止后续批次。打开列表不会自动全量检查。
“未推送”按本地保存的上游引用判断，不拉取远端。没有可用上游时单独提示。横线表示尚无确定结果。
核对结果只保留在当前面板。短时间重新展开可复用，新详情优先。面板切到后台会清除，重新展开时会去掉超过一分钟的结果。
项目名册读取不预热提交快照。选中工作区、打开选择器或滚动到新可见项时，仅核对当前和实际可见的 HEAD；屏幕外的旧工作区沿用快照。短时间重复打开复用核对，状态查询不扩大范围，也没有按冷热程度轮询。
核对沿用有界队列：最多同时进行 4 个 HEAD 探测和 2 个 Git 读取，当前选用和可见项优先。完成一项后让出事件循环并继续填充空闲位置，不再为每一批固定等待下一次轮询；已完成的 Workspace 逐项更新，列表保持可用。
每个 Workspace 的本批仓库检查结束后合并更新，保留选择和可见行位置。普通刷新核对当前和可见项，“…”菜单中的“全量检查提交”会重新核对项目中全部仓库，可查看进度或取消。空间统计独立安排。

“缓存与空间”沿用工作台的紧凑分组行，展示统计摘要、全局缓存、项目缓存和 Workspace 目录。
当前仅注册 Go 提供者，区分编译缓存、模块缓存，以及全局、项目共享和 Workspace 独占目录。
发现路径来自生效的 `go env`、现有运行时缓存规则、环境快照和保留的托管目录；不会安装工具链或迁移缓存。
项目编译缓存的 Go 版本／平台子目录会形成固定目标集合，预览逐一列出。

打开缓存页立即显示已有值，在进入、返回或手动刷新时按需补统计到期项；关闭后在当前遍历的安全让出点暂停，保留已完成目标，不继续走完整个大目录。
Workspace 按最近提交、实际使用及已知代码／准备活动安排统计：24 小时内活跃为 10 分钟，
1～7 天为 1 小时，7～30 天为 1 天，更早为 7 天；当前使用的 Workspace 按活跃项处理。
未知活动的目录首次统计后按 1 天处理。全局缓存为 30 分钟，项目共享缓存参考引用者，间隔为 10～60 分钟。
刷新只更新到期项；“全量重新统计”跳过有效期，重复请求合并。每个目标独立保存结果，暂停或重启后复用已完成项。
选择器只读取快照。占用按磁盘已分配字节估算，不跟随符号链接，硬链接、重叠路径及共享缓存去重。
缓存合计与 Workspace 目录合计分别显示；主工作区目录排除工作台的状态、缓存与隔离 Workspace 根目录。
权限不足、超时和部分完成保留上次成功值与时间，并等待下次使用重试；不同时间的合计标为估算。
APFS 克隆、压缩和写入中的文件会使估算与实际释放量存在差异。

手动清理先预览类型、路径、共享影响范围和估算占用，再使用持久化请求身份启动后台任务。
编译缓存仅设置选中目录的 `GOCACHE` 并运行 `go clean -cache`；模块缓存仅设置 `GOMODCACHE` 并运行 `go clean -modcache`。
两个操作独立，不提供按天清理、自动清理或自定义删除回退。已知准备或文件任务正在使用缓存时禁止清理。
重启后的未完成清理记为中断，响应丢失后查询原任务，不自动重放。
空间扫描期间仍可查看结果、展开详情和提交清理。清理请求优先，跨项目扫描会在安全检查点让出执行；
清理后只使实际受影响的路径统计失效，旧扫描结果不能覆盖清理后的状态。

通用协议为 `cache.list`（快照及逐项更新时间）、`cache.scan`（启动／取消、页面暂停、实际使用活动）、`cache.task`（进度和操作凭据）及
`cache.cleanup`（预览／启动）。操作只接受服务端目标 ID，不接受任意目录或命令。
快照、预览和任务存放在 `stateRoot/cache-management/`，不修改 schema-v1 Workspace 记录。
同一宿主通过 `PASEO_HOME/workspace-workbench/cache-management/operations.sqlite` 对单个统计单元及清理互斥，
独立的控制数据库登记清理优先请求和路径失效版本；请求租约过期不会重放清理。
目录遍历采用异步文件读取，并为交互 Git 请求让出执行机会；统计与读取快照不会刷新活跃时间。

新增工具时实现 [`CacheProvider`](server/backend/cache-provider.ts)，在 `CacheManagement` 注册：
声明提供者／类型标签、范围、实际根目录、Workspace 引用及可用操作，并用工具原生命令执行清理。
聚合目标的每次命令执行前调用 `context.validateCleanup`，成功后调用 `context.cleanupProgress`。
公共层复用计量、任务、快照、预览、身份校验和去重；页面根据标签和操作能力渲染，不限定 Go 类型。
Node、Gradle／Android、Java 等尚未实现，接入时必须补充提供者契约测试。

验证：`npm --prefix paseo-plugin run typecheck`、`npm --prefix paseo-plugin test`，以及
`node paseo-plugin/scripts/verify-cache-ui.mjs`。UI 脚本加载真实插件至隔离 Paseo 宿主，使用临时 Go 缓存，
检查列表／层级、最近提交、清理预览及浅色／深色／390px 面板，不操作日常宿主或注册表。

## 档案话题

每个项目都显示“话题”页签，未启用时可在页内连接 AI 助手并启用，也可从「工具与技能 → MCP → 管理来源」进入。
服务地址、Token、既有资料库和关注群按项目保存；停用不会移除页签或清空关注群。
没有关注群时，页内入口直接打开关注设置；群筛选只列出该项目已关注的群。
“话题”页按方案 C 提供多选列表、原文与媒体展开区、底部材料区。点击话题只读取该话题关联的资料；
上下文须主动打开，默认每个锚点最多返回附近 41 条。列表每 20 秒在页面可见时刷新，选材范围不随刷新扩大。

标题沿用档案工作台的标题规则；正文和上下文显示实际文字及媒体，不重复显示传输占位串。
当天显示时间，跨天显示日期与时间，跨年带上年份。

选择消息会一并选中已就绪、可交接的附件，在底部显示缩略图；原文与附件仍可独立移除，已有分析默认不选。
点击“发送到会话”打开确认窗口，统一预览材料、补充可选的本次说明并选择会话；确认前不会发送或创建空会话。
可沿用当前项目已有会话，也可新建会话：按 Provider → 模型选择，并设置该模型支持的推理强度与宿主权限预设。
首次选择优先使用宿主支持的 Full Access。主机和项目各自记住上次的会话类型、目标、模型、推理强度和权限，刷新后恢复；已有会话发送时保留原有权限与规划状态。成功后可直接“打开会话”。
说明只属于本次材料，关闭窗口保留草稿，清空材料后清空说明；最多 8000 字，不保存为固定提示词。
原文可逐条编辑、补充或还原；本次编辑不修改归档源。单人默认保持简洁，多人保留说话者与日期时间，多个话题的材料合并按时间排列，缺失时间不猜测。
发送确认可直接切换“保留原名 / 姓名缩写”，并记住选择。中文名使用拼音首字母（王远 → WY），非中文名保留原样；同名或同缩写以稳定标记区分。发言者、@ 提及和回复关系一起处理，补选上下文保留已有对应。三点菜单提供排版、对应表、说明预设与发送预览；未确认称呼留给用户编辑，代码、邮箱和链接保留。
所选原文、上下文及可选分析按用户看到的内容固定；话题新增聊天、分析更新或归并不会使已有选择失效，也不会自动加入新材料。读取话题更新保留已有选择，仍可继续勾选或移除材料。
读取聊天时在项目私有目录保存消息副本；图片、视频原件加载后也保存该次实际读取的字节。发送使用这些副本，不重读原文或比较消息版本，不要求消息继续属于原话题；原文变动、移出话题或原件接口随后不可用，都不会替换已认可的内容。补选其他附件保留之前选择的每一份文字与图片，界面预览和实际发送保持一致。
副本位于 `stateRoot/extensions/topic-selections/`，按项目和连接范围隔离，字节使用本地摘要校验；损坏或丢失时不会静默改发另一份内容。旧 ID 引用继续兼容，版本号不同不作为拒绝理由。升级后读取缓存使用新的命名空间，不沿用缺少副本标识的旧界面缓存；已有交接和回执不清理。
会话正文使用本次说明、明确选择的文字及用户选定的排版与模板，不自动加入话题标题、群来源、消息 ID、校验值或检索指令。
原图通过宿主图片输入交付，并在会话中显示可打开原图的图片预览；重载页面后仍可查看，不依赖接收模型回群取图。
相同图片原件仅发送一次。新会话先固定创建结果，再使用普通消息路径发送所选文字与图片。
原件支持图片、PDF、文本和视频。图片、PDF 和文本单件最多 8 MiB，视频单件最多 24 MiB。

钉钉与 TAPD 共用列表行、展开详情、材料行、图片及视频预览和发送确认。话题消息、TAPD 描述和评论使用同一套缩进、分隔和选材控件，保留各来源的专属操作。

列表按共同的关注层级展示。新建、处理中、跟进中和重新打开的记录正常突出；已解决、已关闭、已完成等已结束记录使用灰色标题、较轻字重和灰色状态标记。原始状态名称保留，记录仍可展开回看、选择材料和发送。未知项目流程状态维持正常可读，避免将尚待处理的记录误判为已结束。

图片和视频紧跟各自材料显示，手机宽度可直接选择。视频显示文件名、大小及可用的缩略图与时长。8 MiB 以内的视频可在 Web UI 尝试播放，较大视频通过画面和文件信息展示。MP4、WebM、MOV 可独立选中，发送时交付原视频文件，并在可生成且总大小允许时附上最多 4 张时间点画面，最多合计 24 帧。FFmpeg / ffprobe 缺失或解码失败时显示文件卡片，原视频仍可发送。发送后的会话保留文件名、大小和已有画面，原件按文件附件交付。

TAPD 正文及评论内的 `inlineImages` 按归档服务提供的 Unicode 字符位置展示，并共用图片预览和勾选控件。选择正文或评论时带入其中已就绪的图片，文字与图片仍可独立取消。图片原件通过所选缺陷版本的附件接口读取，发送确认保留所选图片；图片相同的原始字节只交付一次。仅含图片的描述和评论也可选择，不把空文字作为材料提交。

附件合计最多 24 MiB（含视频画面）；不支持或未就绪的原件标明状态。普通会话直接发送完整文字；旧 Workbench 会话的超长原文以完整 Markdown 原件交接，不静默截断。
图片就绪状态按归档服务的同一附件 ID 元数据核对，不以历史话题快照的 `pending` 判断是否仍在下载。前台展开的话题和上下文在原件未就绪时每 10 秒复核，就绪后停止；顶部刷新同时更新已展开的详情。刷新只更新展示状态，不扩大已选原文或附件范围，也不启动采集或下载任务。
宿主接收与模型阅读分开；投递或创建结果未知时只查询同一回执，不自动重发或重复创建。

「话题 → 群聊记录」直接读取已关注群的聊天，支持选择群、搜索和分页读取更早记录。可独立勾选文字、图片及上下文，与话题和 TAPD 材料共用底部材料区及发送窗口；无需等待话题形成，不创建话题或改变采集、建题和回复策略。

引用回复在正文上方显示紧凑引用块，保留原作者、引用节选及可用原件；展开可查看图片，引用内容可随回复选择或独立取消。引用超过服务端预览范围时标为「引用节选」，不将节选当成完整原文，也不以后来编辑的内容替代已捕获引用。
合并转发显示为可展开的「聊天记录」卡片，内部保留原作者、原时间、文字说明、对应图片及嵌套转发。支持整份或逐条选择；部分选择使用减号标记。话题、群聊记录和上下文共用展示、勾选与发送处理。
精简话题记录按相同消息身份和版本补齐转发结构；当前记录已编辑时，只读取可确认的历史版本，补齐读取有界。不从文件名、占位文本或临时下载链接猜测图片归属。无法补齐时保留可用内容并标记不完整，仍可选取和发送。
发送确认保留所选层级；实际会话材料明确区分转发者、原发言者与引用内容。同名图片按实际交付的附图序号关联到对应子消息，相同字节仍只发送一次。来源刷新、后来新增的子消息或原件暂不可用均不扩大、替换或阻止已选副本的交接。

DWS、采集、来源和话题整理模型都在独立 AI 助手服务维护；发送窗口的模型选择只作用于新建的宿主会话。
「工具与技能 → MCP → 管理来源 → 关注群」只维护本地关注列表，并分别展示群归题和 @ 回复状态。
配置可访问的 HTTPS 公网地址后，可从「群设置」进入 Communications 管理权限和回复策略。
更改关注列表或网页地址不会改变 Skill 授权。更换服务、资料库或凭据后需要重新核验。
旧扩展 ID、连接字段、API-v1 SDK、候选与需求历史保持兼容。打开新界面不会注册新的采集项目。

默认地址为 http://127.0.0.1:47191；默认 Token 由后端从 AI_ASSISTANT_HOME、COMMUNICATIONS_HOME
或 ~/.project-communications 读取，自定义连接使用 HTTPS。凭据不返回浏览器，也不写进项目配置。
服务和数据的生命周期独立于 Workbench。接口适配及实施说明见 [话题设计](../docs/design/archive-topics/README.md)。

### 需求表

在「话题 → 需求」选择已有绑定，或选择「绑定新表」。粘贴钉钉多维表链接后选择数据表，也可以用默认模板新建。
新建多维表只创建表结构。先核对字段，再点「保存配置」发布到当前项目。说明和状态必须映射，标题可选，列表用平台记录 ID 定位。
同一项目可以关联多张表。切表保留各自的搜索、状态筛选和详情位置。更换目标会新增绑定，保留原表和记录。

在「需求设置 → 业务规则」配置 Skill 版本和登记、分类、补充规则。保存配置保留 Communications 的现有授权。
新表默认没有群聊和单聊权限。接入后或在「需求设置 → 表格权限」查看名单，点击「在 Communications 管理权限」，使用管理员身份为当前表授权。返回后可点「刷新权限」。
群聊和单聊权限独立，项目关注群只控制本地浏览。获得查看权限的对象可看到表内记录和登记时纳入的原话、附件。手动通知需同时有查看和通知权限。提示「可用」表示助手配置与身份有效，执行时仍需核对平台权限。
若服务未声明支持独立授权，已有绑定仍可读取和选择。请先升级 Communications 再新建或保存配置。

打开需求即可查看登记时关联的原话和附件，无需先找到话题。「查看前后消息」另按原群访问范围读取。
勾选需求默认带入正文和表中就绪的图片，原话及其他附件另选。可与群聊、话题和 TAPD 混选。编辑发送副本不会回写原表。
在「发送到会话」选择已有会话，或为新会话选择模型、推理强度和权限。核对本次说明与材料后，手动确认才投递。
打开详情、选材和预览均不会自动创建工作区、启动开发或修改需求状态。

「改状态」只写所选记录的状态，批量时只列出共同状态。操作后读回核对。状态修改不发群消息。
「发送到钉钉」只提供同一来源和账号下所有所选表共同授权查看并接收汇总的群。每群最多 30 条，正文最多 12000 个 UTF-8 字节。
发送身份为各目标群绑定的钉钉机器人。默认模板包含需求编号、标题和状态。可在「我的补充（选填）」输入说明，另起一段附在每个所选群的汇总末尾。留空只发汇总。仍可逐群修改汇总或恢复默认模板，均不写回需求表。发送为群内文字消息，不会自动引用原话或附加文件。

修改后重新生成预览，点「核对发送」查看各群的最终文字。预览有效期 10 分钟，确认后逐群发送。平台已接收时仍需区分最终送达。结果未知时仅核对原请求的回执。

### TAPD 缺陷

「话题」页的文字标签可切换到 **TAPD 缺陷**。列表读取当前资料库中分配给已授权 TAPD
账号的待办，可按项目、标题或编号查找。勾选整条缺陷会带入就绪的描述和支持交接的附件，
评论可逐条勾选。钉钉和 TAPD 的选择共用「已选材料」和发送确认，可在同一次发送中带入会话。

档案服务需支持缺陷档案接口（Communication-Service 0.2.132），在所选资料库中添加 TAPD
来源并完成授权。同一操作者管理的服务部署可启用 `AI_ASSISTANT_ISSUE_MACHINE_READ=1`，
供 Workbench 使用现有服务 Token 读取。登录、重新授权及主动开始同步在档案服务完成。
若服务地址是本机连接，在「话题设置 → 连接」填写「档案服务公网地址」，使用 Access 等
网关发布的 HTTPS 地址并保留路径前缀。「打开档案服务」通过该地址进入当前资料库的 TAPD 页面。
Workbench 的刷新只重读服务内的列表和版本。选材读取所选缺陷的历史版本，新增评论或状态更新不替换已选内容；冻结后的投递只复核当前读取授权，不因记录更新或移出待办而阻止发送。账号或项目撤权仍需重新授权。
具备平台写入授权且服务同时开启 `AI_ASSISTANT_ISSUE_MACHINE_READ=1` 和 `AI_ASSISTANT_ISSUE_MACHINE_WRITE=1` 时，
可从缺陷详情选择当前允许的目标状态，填写必填项，确认后读取平台状态。流转使用平台当前版本，材料继续绑定归档版本。
只读时如有原站链接，可打开 TAPD 处理。
接入细节见 [两端接口说明](../docs/design/tapd-topics-handoff.md)。


## 资源与 I/O 活动

原「缓存与空间」改为「资源」，包含「空间」「I/O 活动」和「用量」。空间首页分别展示缓存占用、
Workspace 目录占用、缓存范围和前三个 Workspace；完整列表可搜索，路径、测量时间及清理操作
在详情中查看。清理仍须预览并确认，普通 Workspace 目录不提供缓存删除按钮。

「用量」默认显示「本机」，点总量上方的范围可切换至当前项目、工作区或会话。胶囊保持会话累计和工作区今日两种口径。本机合计覆盖已启用的 Codex 和 OpenCode，包括没有项目关联的独立会话。按项目查看时它们显示为「未归属」。订阅剩余额度按账号展示。

I/O 活动按分钟记录本插件及其后端的文件 API（含 SQLite 语句与监听注册）、Git／其他子进程、
HTTP 请求和连接尝试。实际执行、缓存复用与共享合并分开计数，明细保留根触发、来源、耗时、
已知字节与错误类别。此处是应用 API 次数，不是物理磁盘 IOPS；不统计原生宿主或子进程内部的读写。
不保存内容、聊天正文、原始命令参数、URL 或凭据。未覆盖、重启和容量裁剪时段不补成零。

轻量记录默认开启，保留 7 天、最多 16 MiB；详细采样须手动开启，最多 10 分钟。
存储在 Paseo home 的 `workbench/io-activity.sqlite`，本插件与所属后端共用；独立运行的后端
在未收到插件记录地址时仅使用本项目 stateRoot 下的数据库，测试不会落入日常 Paseo home。
记录批量写入，空闲无写入定时器；自身写入不递归记录。记录设置可查看占用、批量写入开销、
省略／丢弃数量并复制导出。本页只在打开、返回前台、切换范围或手动刷新时读取记录，
不触发 Git、目录扫描或后台轮询。采样开关到期只停止增加详细样例，不启动其他工作。

隔离实际宿主与浏览器验证：`npm run test:resources-ui`。它使用临时 Paseo home、项目注册表、
Git 仓库和 Go 缓存，并在退出时关闭该宿主；截图及验证报告写入临时目录。
