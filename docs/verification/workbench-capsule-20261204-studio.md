# 方案 A：Mac Studio 验证

基于清理版提交 `f5eddaf`（0.27.0）实现，版本 0.28.0。工作目录仍是由 Workbench 创建的 `retire-workflows-status-a`，模型保持 gpt-6.1-sol / Max。

## 已完成的前置发布

0.27.0 已发布：[Release](https://github.com/ZSA233/workspace-workbench/releases/tag/v0.27.0)，[Actions](https://github.com/ZSA233/workspace-workbench/actions/runs/47194627459)。main / stable 均已推进到 f5eddaf，下载的发布附件通过 SHA256SUMS 校验。Mac Studio 日常插件已通过 `paseo plugin update ... --ref stable` 更新到同一提交，正常运行；更新后现有原生会话的 HTTP MCP 身份有效，原生 ID/线程/模式和 gpt-6.1-sol / Max 保持。

该更新完成后才编写方案 A。没有恢复旧 stdio 或另一套 MCP，没有使用旧整包补丁，没有提交 `.local` 参考资料，也没有改动根目录的未跟踪 findings 文档。

## 代码与单元检查

- TypeScript、版本一致性、发布包和 `git diff --check` 通过。
- 全量 Node：1026 项，1025 通过、0 失败、1 跳过（需要外部 communications Go 服务二进制）。日志 `/tmp/workbench-studio-a-full-tests.log`。
- 最后定向检查 36/36 通过，覆盖单胶囊最多一个、200 次上下文切换清理、相同焦点不重复注册、跨 host/目录和多 pane 歧义、移除记录拒绝、偏好 revision 冲突及未知字段保留、原生文件选择、Android 入口零全局观察压力。
- 网页可选胶囊和原生文件观察独立初始化，前者失败不能停用后者。胶囊内容在请求前校验 host / workspace / agent 的完整匹配。

## 实际隔离宿主与浏览器

运行 `WORKBENCH_VERIFY_OUTPUT=/tmp/workbench-studio-a-ui-final node --experimental-strip-types paseo-plugin/scripts/verify-capsule-ui.mjs`。

Mac Studio 的实际 Paseo 0.19.0 加载实际插件，独立 Paseo home、独立注册表、真实临时 Git 仓库。Agent 使用本地 Codex app-server 协议夹具，禁止额外自动标题提供方，不调用真实模型。浏览器为 Playwright Chromium 151.0.7922.34，直接操作真实宿主页。不是 mocked Agent UI，也不是实际模型或物理手机验收。

通过 7 项场景：

1. 当前会话只有一个 Workbench 胶囊；收起 12 秒内插件 RPC 数零增长。
2. 桌面概览在胶囊上方锚定，内容 288px，展示实际创建的一个仓库、排查验证用途的 Workspace。
3. 展开后 6 秒无轮询；显示字段保存后关闭/重开仍保留。
4. 底部按钮进入同一原生会话的完整 Workbench。
5. 切到另一个项目的原生会话时，胶囊和数据替换，不显示前一项目工作区。
6. 390px 触控移动浏览器使用适度高度的宿主底部 sheet，无横向溢出，聊天内容仍可见。
7. 触控关闭、重开及完整 Workbench 入口可用，两个原生会话的线程 ID 与模式不变。

原始报告和稳定动画后截图：`/tmp/workbench-studio-a-ui-final/report.json`、`desktop-collapsed.png`、`desktop-overview.png`、`phone-collapsed.png`、`phone-overview.png`。页面脚本错误 0。宿主的 React Native Animated 在网页使用 JS 回退提示保留在原始报告，不作为原生性能证据。截图中的工作区、数字和用途来自该隔离 Git 夹具，不代表用户业务项目状态。

同一运行也完成 verify-live 的实际插件 HTTP MCP、退役入口拒绝、创建/补仓库、100 次断线、内存有界、重载/卸载、后端故障和 socket 回收。修正验证脚本启动时序：先执行一次原生 API probe，再等待连接状态，避免在后端健康已就绪但懒连接尚处 idle 时提前断言 connected；生产连接逻辑没有修改。

版本元数据升至 0.28.0 后，再分别运行 `WORKBENCH_LIVE_MCP_IDENTITY=1` 与 `WORKBENCH_LIVE_CODEX_RETRY=1`，两轮实际隔离宿主均通过。前者再次验证旧配置迁移、现有原生线程的单 HTTP 身份、跨项目拒绝和实际备注写入；后者验证 willRetry 同轮次、容量/额度失败不自动继续、原生手动继续正常。两轮各含 100 次断线、后端故障恢复和卸载回收；日志为 `/tmp/workbench-studio-a-live-identity.log` 与 `/tmp/workbench-studio-a-live-retry.log`。

## 保留的限制

- 当前 SDK 无原生焦点会话接口。原生 Android/iOS 胶囊只在明确打开该会话面板后按需启用；不承诺普通聊天首次加载即自动出现，也没有物理设备验收。原有完整 Workbench 入口与 Android 生命周期保护继续保留。
- 宿主 Git +/- 没有正式隐藏接口，保持原样，不修改全局宿主安装文件。
- 清理阶段已定位的完整 Workbench 手动刷新 P95 门槛和 HTML 页内触控模拟断言，在同机 0.26.0 对照也失败；见 [清理验证记录](retired-workflows-20261204-studio.md)。本次没有把这两项既有限制改算通过；方案 A 底部卡片的真实触控点击通过，不代表 HTML iframe 或所有 UI 压测通过。
