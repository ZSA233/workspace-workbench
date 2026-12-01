# 通讯话题归属

通讯服务拥有暂定/确认、归并和回复准入。Workbench 复用 archive-v2 连接，
不会把选材、预览或转发解释成人工确认。

ArchiveTopics 的显式投影保留 associationState、associationConfirmation、
provisionalReason、associationObservation、pendingMerge、mergedIntoTopicId、
canonicalTopicId 与归并历史引用。旧记录按 confirmed 显示。
选择器将归属与原处理状态并列展示；历史和目标导航继续使用项目关注范围内的读取接口。

材料冻结后仍校验源 revision、inputRevision、原话和附件版本。归并导致原话移走时，
用户需要打开目标重新选择并预览；不静默扩展或替换原选区。
原话题已有分析可按当前版本重新预览，保留其原始记录身份。

验证：聚焦 connector HTTP 契约、原件选择及版本变化 Node 用例、类型检查，
以及隔离 Paseo 宿主的 1440px / 390px 界面和历史导航。合成数据和截图保存在 Git 外，
正常插件仅在发布阶段更新，不在 QA 时重载。

2026-12-01 已将功能提交 `0fd26b5a68f6addbd13f9641d8f3035c84e2f4b1` 合入
远端 main 并发布 `v0.19.0`；发布时 stable、发布标签与制品来源一致。
本次切换时生产实际安装为 0.19.0。标准安装器的 HTTPS / SSH 拉取均超时后，复用现有干净的
受管 Git 安装目录，核对发布提交并切换，再通过标准插件 reload 入口重载；
保留原插件 ID、公开仓库来源、配置及 MCP 会话身份，依赖锁除版本号外没有变化。
未创建额外检出或修改宿主代码，原提交保留为回退入口。

生产只读检查确认插件运行、observer 版本和现有连接修订，通讯服务为 0.2.285。
当前项目没有关注群，列表按既有范围为空；没有扩展项目范围或写入示例话题。
归属字段、归并历史导航和冻结材料版本变化已通过隔离真实 HTTP / Paseo 宿主验证，
未向群或个人发送消息。安装及验证回执保存在 Git 外。
收尾同步后续主线 0.20.0 的媒体预览提交，保留上述功能及其独立发布记录。
