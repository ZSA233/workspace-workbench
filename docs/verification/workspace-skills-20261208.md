# 工作区技能实现验证（2026-12-08）

开发基线 `origin/main` f82447c81f7b910e5fca9011ce2a5d64c074d1a8；通过 Workbench 创建受管 Workspace `dingtalk-workspace-skills-20261208`，requestId 为 `workbench-dingtalk-resource-skills-20261208-v1`。实现会话为 GPT-6.1-Sol，thinking=max，未更改模型。根 checkout 的他人未跟踪文件未修改或纳入提交。

## 实现结果

- 设置菜单「工作区技能」：目标 Workspace/实际 cwd 选择、包版本与位置、安装/更新/停用/移除、原连接配置入口、来源/账号选择、申请策略、发现与会话核验、逐项申请确认。
- 随安装包分发的 `dingtalk-resources` 1.0.0、通用宿主调用器和按需参考，无用户/系统全局技能安装，无新增全会话钉钉 MCP schema。
- 自有文件摘要、修订与实例校验，冲突/用户修改保留，停用即时撤销授权；服务账号/会话/材料隔离。
- 10 个只读操作、原件、冻结来源材料与有界分块、业务状态和缺口处理，独立草稿/明确批准/提交/回执状态；未知操作不重发，不阻塞读取。

## 定向验证

`npm --prefix paseo-plugin run typecheck` 通过。

受影响的 Node 测试 41/41 通过（未跑全量套件）：workspace-skills、mcp-router、mcp-tools、session-environment、agent-identity、mcp-configuration、basic-reads。覆盖安装 A/B 隔离、升级/移除保留用户文件、同名/符号链接拒绝、实际 Codex repo 级发现、固定网关前缀与账号、业务失败仍 HTTP 200 的处理、原件与冻结材料分块、跨会话/账号拒绝、精确权限角色/审批人、逐项批准、相同 requestId 参数冲突、断线/重启未知回执不重发、只读不被未决申请阻塞、宿主执行边界和多会话相同 requestId 的批准隔离。

`npm pack --dry-run --json` 确认 SKILL.md、manifest、按需参考、通用调用器、服务端模块均包含在插件包内。Skill Creator 的 quick_validate 通过；另以实际 Codex app-server 验证 `.agents/skills/` 的 repo scope。

首次沙箱运行因不允许监听本机端口/后端 socket 而失败；获得授权后在隔离环境重跑通过，不将沙箱拒绝记作产品测试失败。

## 实际宿主 UI / HTTP 证据

命令：`node --experimental-strip-types paseo-plugin/scripts/verify-workspace-skills-ui.mjs`。

实际 Paseo 0.19.0 加载本 checkout 插件，使用独立临时 home、registry 与真实临时 Git 仓库。Playwright（Browser 插件不可用）在 1440×1000 和 390×844 检查：

| 检查 | 结果 |
| --- | --- |
| 页面身份、有意义内容、无框架覆盖层 | 通过 |
| 原设置入口 → 目标选择 → 安装 | 通过，读取实际安装文件 |
| 原连接 → 钉钉来源/账号 → 保存授权 → 检测 | 通过，配置由插件持久化 |
| 本机 Codex 发现与宿主会话绑定分别显示 | 通过；未把夹具的空技能列表当已加载 |
| 复制到 cwd 的调用器 → 实际 session HTTP 网关 | 通过，返回 permission_required 并保存来源材料 |
| 申请草稿 → 设置精确展示 → 允许本次申请 | 通过，读取持久草稿确认 approved；未提交通知 |
| 服务新接口未部署（404） | 显示服务不可用及 service_http_404 |
| 手机布局及操作 | 有界对话框、内容换行、可滚动、控件可见 |
| 停用/移除 | 实际技能文件移除，授权撤销 |
| console / page errors | 无页面错误；仅宿主 React Native Animated 的 useNativeDriver 降级提示 |

完整检查、截图和宿主日志保留在 Git 外的临时 QA 输出目录。`skills-desktop.png` 与 `skills-mobile.png` 已人工查看，与原设置复用同一组件和视觉规范，无裁切/重叠。

实际宿主、HTTP 网关、文件安装与本机 Codex discovery 均为真实运行证据；communications-service、Agent 协议与文档数据为小型夹具，不是现网读取或真实模型自动选技证明。未重载用户正常插件，未注册临时项目到正常 registry，未给文档所有者发送测试申请。

## 首次交付时的外部依赖与未验证范围

communications-service 的 aee46fb6/b1252931 尚未合并上线；当前实现以对应实际 API 文档/模型/路由为契约，不改服务、模型或 gateway 部署做 QA。真实 DWS 全资源类型、权限申请审批与蓝湖真实任务端到端需要服务发布后的独立联调；本次没有私有文档 URL、账号或正文进入 Git。

安装/配置后已有会话需由用户通过宿主原生入口重新打开。发现刷新不证明运行会话热加载；宿主命令接口只报告名称，不能证明内容版本。其他引擎发现/加载尚未验证，界面明确标注。未知提交通过原 requestId 只读恢复；服务未发布或查询无结果时保留未知，不通过重发找回 ID。

## 产品文案收尾复核

默认设置文案改为用户表达；申请、会话、账号及审批人 ID、原始回执和检查诊断移入默认折叠的详情，安装位置、目标工作目录及文档链接继续可见。权限显示已知中文含义及原值；新草稿仅记录平台实际提供的审批人姓名，无姓名仍使用原 ID，不编造。原权限/审批人标识及提交参数不变。状态继续分别显示「已安装」「已找到技能」「可用性待确认 / 需重新打开会话」。

本次只运行 typecheck、原有 workspace-skills 的 11 项定向测试，以及既有隔离 UI 脚本的 7 项检查，均通过。UI 复核增加了当前页面默认不含技术术语/会话 UUID、原标识默认隐藏、详情展开后原标识可见、收起后隐藏的断言；平台姓名展示与无姓名回退复用原有契约测试。没有扩大到全量套件或重载正常用户插件。

新 QA 输出目录为 Git 外的 `wb-skills-ui-7rLpxX`，包含 report.json、skills-desktop.png、skills-mobile.png、skills-mobile-details.png。桌面 1440×1000、手机 390×844 截图已查看；折叠/展开均无裁切或重叠，页面异常为零，仅保留原宿主 Animated 降级提示。服务端新 API 仍待发布，本次仍使用隔离夹具，没有真实权限申请。

## 丢失申请回执的只读恢复接入

文案收尾之后接入新增 GET `libraries/{lib}/sources/{sourceId}/dingtalk/access-requests?requestId=…`（operation_id=ReadSourceDocumentAccessRequest），继续复用原 v2 archive 包装、网关前缀和服务认证。缺 operationId 的 unknown / 中断 sending 按原 requestId 查询；已有 ID 仍使用 capability-operations 原路径。回执查询不访问 capabilities 或平台，不因来源当前停用或账号切换而阻断，但仍要求本地原会话草稿和范围匹配，并复核返回的资料库、来源、原账号、URL、requestId、操作类型、request 中原角色/审批人/理由/通知方式及已有 ID。匹配后保存原 ID 与回执；pending/unknown 不认定提交或批准。404、未部署或查询断线保持 unknown，重查只发 GET，不自动重复 POST。

只运行 typecheck 和 workspace-skills 定向测试（14/14 通过），不重跑无关 UI 或其他套件。新增小型夹具覆盖丢失 POST 响应后重启恢复、原账号已失效/切换仍可核对、requestId 路径编码、找到 ID 后回到原查询路径、404/旧服务/查询断线保持未知、回执身份不符拒绝保存、不同会话不能借用原草稿，以及只读获取不触发第二次 POST。平台姓名与精确批准的原回归继续通过。

维护的 Skill 包版本升为 1.0.1，仅更新按需参考中的恢复说明。服务端路由以 666a508c 的最终 query 契约和开发文档核对，仍未上线；本次为契约夹具验证，不作为现网恢复证明，没有发送真实权限申请、修改服务部署或重载正常插件。

后续根据服务端统一 request 投影收紧旧版本处理：三种回执（POST、operationId GET、requestId GET）都要求完整身份及 role/approverIds/reason/notifyMode，本地通知方式以 `||''` 归一；缺字段要求新服务版本，参数不符报告冲突，不采纳回执、不自动重发。原有定向测试补充旧 POST 与旧 operationId 回执缺字段、已知 ID 的参数冲突、缺通知方式等断言，typecheck 和 workspace-skills **15/15** 通过，未重跑 UI。

最终按服务端 **666a508c** 修订为 query 路由 `GET .../dingtalk/access-requests?requestId=…`，替代路径参数草案。Workbench 使用 URLSearchParams 编码原编号，定向夹具验证斜线、点段、加号、中文和查询保留字符完整往返且固定路径不变；补充 HTTP200/code404 的缺回执信封，直接确认 CommunicationsConnection.archive 抛出 document_access_request_missing，并验证调用仍保留 unknown、没有第二次 POST。typecheck 和 workspace-skills **15/15** 通过。仅协议/测试/维护文档调整，未重跑无关 UI。外部依赖为 aee46fb6、b1252931、666a508c 的兼容发布，当前均未作为新服务上线证明。

## 2026-12-09 最终发布与连接收尾

前述服务待发布说明属于各阶段的历史记录。最终communications-service后端0.2.363、Web0.2.360已由服务所有者发布，inspect/fetch/elements/access_info/original与requestId GET未找到分支真实验证通过。Workbench0.31.1、能力包1.0.2已发布并实际加载，正式附件594个文件与安装一致，实际配置连接到该服务且来源目录可读。原件经过退避补读后成功；没有真实权限申请。有效回执找回和未知提交不重发仍是契约夹具证明，未扩大为真实通知恢复或审批证明。当前开发工作区尚未启用技能，真实Agent自动选技全链路未验收。最终版本、服务提交、75秒超时补丁与证据边界详见[组合读取验证记录](dingtalk-read-timeout-20261209.md)。
