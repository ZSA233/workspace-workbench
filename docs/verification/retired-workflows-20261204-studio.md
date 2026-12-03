# Mac Studio 工作流退役验证

基线为 fetch 后的 `origin/main` / `fc5c77c`（0.26.0），在 `retire-workflows-status-a` 独立 Workbench Workspace 重做，清理版为 0.27.0。没有套用旧版 patch、cherry-pick 旧整包或改动根目录的未跟踪文档。

移除 Workbench 自动继续恢复、审核集/自动审核/修复/Reviewer/执行报告、自有任务交接和执行会话控制、专用权限关系设置、父会话通知；真实 UI、RPC、MCP 与运行时注册一并删除。保留单 HTTP MCP、原生会话、独立话题/需求资料投递，以及 0.26 的文件/HTML/媒体、Git、会话标题/关联/上线状态、用途/需求来源和默认关闭的 staged integration。

历史绑定提取到只读模块；公开历史读取与材料投递不再依赖任务控制器。旧磁盘记录和未知字段保持原样。退役审核/执行状态不再作为后端范围和缓存锁；实时原生会话、准备任务、文件任务及 Git 删除检查仍各自生效。永久删除不擦除原生会话或历史关联。

## 本机验证

- TypeScript、版本一致性、发布包和 `git diff --check` 通过。
- 最终 Node 全量：1021 项，1020 通过、0 失败、1 跳过。跳过项需要独立 communications Go 服务二进制，不算外部服务验收。日志：`/tmp/workbench-studio-v027-tests.log`。
- 发布包断言退役任务/审核/恢复模块与 stdio 入口均不存在；HTML、资料、会话整理、Git 和 HTTP 网关运行时仍在包内。
- 当前 HTTP 公共工具目录为 6 项；开启实验合并时额外 1 项。旧 worker/Reviewer 及未知角色只提供连接检查，不能回退到交互式权限。

## 实际宿主证据

运行的是 Mac Studio 的 Paseo 0.19.0 与实际插件，使用独立 Paseo home、独立项目注册表和真实临时 Git 仓库。Agent 使用本地 Codex app-server 协议夹具，不调用真实模型；自动标题候选限制到不可用测试提供方。不是 mocked Agent 测试，也不是实际模型测试。

- `WORKBENCH_LIVE_MCP_IDENTITY=1 node paseo-plugin/scripts/verify-live.mjs` 通过。旧 stdio 配置备份/停用、两次重载后单 HTTP 入口、跨项目精确身份、原生 ID/历史/模式和实际备注写入均通过。
- `WORKBENCH_LIVE_CODEX_RETRY=1 node paseo-plugin/scripts/verify-live.mjs` 通过。`willRetry` 保持原轮次；容量/额度最终失败经过旧恢复间隔和插件重载仍只有一个输入/轮次；明确的原生手动继续正常。
- 两轮均通过退役 RPC 拒绝、创建/补仓库/部分失败重试、脏文件删除保护、100 次断线、插件重载/卸载、后端崩溃恢复及 socket 回收。
- 日常插件在这些验证期间未重载；测试项目没有进入正常注册表。

## 界面验证边界

使用实际宿主页和 Chromium 151，通过页面上的正式按钮完成隔离实例的首次插件授权。测试脚本适配了当前宿主引导、可见页签定位和测试语言，没有修改全局宿主文件。

实际 Workbench 已验证面板/仓库详情、接管、搜索、缓存切换、文件自动更新、失焦/回焦、60 秒空闲零额外 Git 命令、插件重载及后端故障恢复。实际 HTML 已验证 CSS/字体/图片/脚本、隔离来源、源码切换、原字节下载、修改后刷新、原生文件页和 360px 宽度；截图与原始报告保存在本机忽略的验证目录。

完整 UI 压测与 HTML 触屏用例按各自报告记录，不能把已完成的步骤当作全部 UI 通过。当前 HTML 触屏模拟在页内按钮点击后的断言未通过；不是物理 Android/Pocket 验证，未据此改动既有预览实现。

## 同机基线对照

为区分清理回归与既有问题，将 `fc5c77c`（0.26.0）通过 `git archive` 读取到 `/tmp/wb-baseline-026-source`，用同一个验证脚本、同一宿主和独立 home/注册表加载。没有创建手工 worktree，没有修改根工作目录或日常插件。

- 当前清理版完整 UI 的前 18 项功能检查通过，覆盖多文件 Diff、外部提交、范围选择、嵌套 Gitlink 创建和退役入口缺席。随后手动刷新 P95 约 5866 ms，超过脚本既定 5000 ms 门槛。0.26.0 对照 P95 约 5839 ms，同样未达门槛；本次未把这项既有性能限制改算通过，也未放宽阈值。
- 当前版与 0.26.0 均完成 HTML 前 11 项桌面/窄屏功能检查，并在相同的触屏模拟页内按钮断言处未通过。没有把该模拟结果写成物理手机或全部 HTML UI 通过。
- 对照原始日志为 `/tmp/workbench-studio-baseline-ui.log` 和 `/tmp/workbench-studio-baseline-html.log`。旧版对照仅用于定位这两项限制，不替代清理版 Node 与实际宿主验收。
- 本机项目的 `agent-bindings.json` 无遗留执行绑定；没有停止或改写正常原生会话。
