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
