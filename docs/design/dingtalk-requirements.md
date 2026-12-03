# 钉钉需求来源

内置「档案话题」扩展的「话题 → 需求」读取档案服务已配置的需求表。开发者自行勾选几条，预览后发送到当前、已有或新会话。一次发送不要求新建 Workspace，也不创建业务批次或自动开发任务。

## 使用

1. 在档案服务「机器人设置 → 工具 → 基础能力」配置多维表绑定及字段。说明必须指向当前 richText 字段，不沿用隐藏的旧 text 列。绑定保留来源账号、资料库、文件、表和版本；状态选项应填写原表实际名称，例如待处理、进行中、待测试、待上线、已上线。优先级、附件可选，标题值可空。
2. Workbench 沿用现有档案服务连接，启用话题，在「需求」的设置中选择该绑定。这里仅保存项目选择，不配置钉钉凭据，不改表单、分享权限或远端发现策略。
3. 搜索、筛选、展开并勾选需求说明、正文图片或独立附件。正文图片按 Unicode 位置显示；附件原件在勾选时保存副本。列表一次请求 30 条，空筛选页保留继续读取入口。
4. 在共用「已选材料」中打开发送预览，选择目标会话及可选说明。刷新列表或原表新增内容不改变已选副本。原表、来源账号或配置变化会要求重新选材，不能静默改用另一张表。
5. 展开需求可查看发送目标、回执和当时材料。发送受理与需求处理状态分别记录。单条及「更新所选状态」显式写入原表并读回；发送不会自动完成需求。

未配置、接口未开放、授权撤销、字段失效和分页异常均有提示。状态写入结果未知时保留原请求，页面提供「核对原回执」；未确认前阻止新的状态操作和换绑。核对不重放 PUT。已确认的服务回执仍可在来源变化后核对；无法读回当前原表时明确显示失败原因，不宣称当前状态已改变。

## HTTP 边界

Workbench 只调用既有 archive-v2 基础能力：

- `capability-bindings`：发现资料库内配置；显式投影，凭据不传 UI。
- `capability-bindings/{id}/fields`：绑定前核对当前字段和账号读取权限。
- `capability-bindings/{id}/requirements` 与 `requirements/{recordId}`：搜索、状态、游标、列表及详情。
- `capability-bindings/{id}/records/{recordId}/attachments/{resourceId}?fieldId=...`：正文和附件原件，不访问材料中的任意 URL。
- `PUT .../requirements/{recordId}`：只发送状态、固定 bindingRevision 和 requestId。
- `capability-operations/{operationId}` 及其只读效果的 `/reconcile`：核对原写入，不再次提交。

配套 communications-service 改动在受管 Workspace `dingtalk-requirements-adapter`，基于 origin/main；需要和本实现一起评审、后续分别部署。生产代码不导入另一仓库。

需求读取的增量投影包含 `descriptionText`、`descriptionState`、`inlineImages`（fieldId/resourceId/name/offset/state）、`materials`、`effectiveStatus`、`priority`；服务保留原 `description` 和 `attachments` 以兼容旧调用方。空原状态的有效展示值为待处理。遇到无法识别的富文本结构，服务标为 partial，Workbench 不把它冒充完整原文。正文图片需要服务返回可读取的原件资源 ID；临时 URL 不能代替原件。

## 所有权与保存

`archive-requirements.ts` 负责来源发现、项目绑定、读取和授权核对；`requirement-copies.ts` 保存所见详情及已加载原件，内容寻址且不覆盖。列表不落成需求主库；主数据、平台适配和状态始终由档案服务及原钉钉表持有。

需求选择是独立领域，通过可选 `requirementSelections` 接入 `TopicMaterials` 的冻结、大小限制、目标选择、原投递 claim/receipt 和会话图片链路。记录原账号、资料库、表、记录身份、配置指纹、材料 ID 和原件摘要；历史索引引用原冻结预览和目标回执，不另建需求生命周期。

状态操作由 `requirement-updates.ts` 先持久化意图再请求服务。重启、请求重复和结果丢失只读取原操作；未提交的其他条目明确标为未提交，不自动续跑。业务状态以服务读回为准；已经确认的写入与随后发生的外部状态变化分别显示。沿用旧扩展 ID、话题/TAPD RPC 和材料回执格式，不迁移旧项目或会话身份。
