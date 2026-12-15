# 单胶囊工作区概览（方案 A）

0.27.0 已先完成工作流退役、发布、stable 推进与 Mac Studio 插件更新。该步骤之后才基于同一个独立 Workspace 实现方案 A；没有采用 Mac mini 的旧代码补丁。

## 显示与状态归属

收起只有 `Layers` 图标、Workbench 文案及宿主展开箭头。桌面使用 SDK popover，在胶囊上方显示约 312px 的浮层（内容 288px）；手机网页使用宿主 compact sheet，内容高度随少量字段变化，不打开全屏 Workbench。明确关闭按钮、显示字段选择、手动刷新及底部完整 Workbench 入口均通过 SDK 提供的上下文和关闭能力实现。

展开后在名称下方显示[用量](subscription-usage/README.md)，包括会话累计、Workspace 今日和账号额度。点击数字打开对应明细。

默认字段为真实工作区名称、仓库数与用途，可选分支。工作区名称始终显示，其他字段由用户在概览中调整并存入现有 host 级 UI 设置。未记录值明确标注；不显示示意图的固定工作区、仓库数、待处理数或环境状态，不从权限预设或 `running` 推断执行/计划状态。

展开时通过官方 `useWorkspace` 读取当前原生目录，兼容已有本地目录快照。项目按目录边界和最长匹配确定，等长冲突拒绝猜测。工作区选择复用现有 host / 项目 / 原生 Workspace 偏好键，只接受仍存在的记录；没有选择时向后端按精确目录识别，无法匹配则明确提示选择。不借用全局或其他会话的最近项目。跨 host 的内容属性在发起读取前校验，延迟响应在关闭或上下文变化后丢弃。

## 压力与生命周期

SDK 0.10.2 的 composer pill 要求明确的 workspaceId/agentId，没有通用的“当前焦点会话”注册。网页复用既有 native-file-context 的有界、结构检查适配器，只读取当前路由、可见 pane / sheet；不遍历全部 Agent，不新增轮询或 host API 流。最多注册一个胶囊，换会话时先移除前一个，无法判断或卸载时移除。未知宿主结构降级到既有完整 Workbench 入口；胶囊注册失败不会破坏文件选择观察。

原生 Android/iOS 不运行网页适配器。只在用户明确打开当前会话的 Workbench 面板后按需注册一个胶囊，普通 Android 聊天启动保持零会话/工作区全局监听和零新增轮询。当前 SDK 下不能同时保证原生全自动焦点胶囊和这一压力边界；原有入口保持可用，后续可在正式焦点接口出现后替换适配层。

收起不发 RPC。概览挂载时读取项目、UI 偏好、已有 Workspace 列表、必要的目录识别及 SQLite 用量摘要，只有明确刷新才重读。没有计时器、全量 activity 扫描、Git refresh/fetch 或模型调用。显示字段保存按最新 revision 合并，只修改 overviewFields，保留其他和未知历史设置。

## 宿主 Git 行数

核对本机 Paseo 0.19.0 实际网页的 `WorkspaceDiffStatPill` 及当前插件 SDK：父级 `AgentTracks` 直接渲染该宿主组件，组件参数仅有 serverId、workspaceId 和 onPress；没有插件可用的隐藏接口。Workbench 只管理自己的胶囊，不改全局安装文件、宿主 CSS 或宿主 Git 功能。
