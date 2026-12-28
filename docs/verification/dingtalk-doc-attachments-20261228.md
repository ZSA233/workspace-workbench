# 钉钉在线文档原生附件验收

2026-12-28 完成开发与隔离验收，未部署。线上读者能否看到卡片并下载原件仍待验证。未使用真实账号、真实材料或线上文档，未分享链接或变更权限。

## 接口依据

- [钉钉帮助中心](https://help.dingtalk.io/zh/docs/admin-guide/storage-quota)说明编辑器支持插入本地文件和压缩文件。[钉盘 JSAPI](https://open.dingtalk.com/tools/explorer/jsapi?id=10318) 的上传、选取文件功能不能证明已插入正文。
- [官方 DWS 1.0.74 媒体操作](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/v1.0.74/skills/multi/dingtalk-doc/references/doc/doc-media.md) 提供 `+media-insert`、`+media-list` 和 `+media-download`。[插入实现](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/v1.0.74/internal/helpers/doc.go#L635-L805) 获取文档附件上传凭证，上传原始字节，为非图片插入 attachment 块，再回读结构。这里使用官方 DWS 的文档能力，没有假设普通 REST 应用具备同等授权。
- [JSONML 结构参考](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/v1.0.74/skills/multi/dingtalk-doc/references/doc/format/doc-jsonml-schema.md) 描述附件表示。[媒体块扫描](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/v1.0.74/internal/helpers/doc_media_blocks.go) 同时识别嵌套资源。JSONML 投影、Markdown 占位、卡片名称都不能单独证明实际文件可下载。已有[结构成功但网页空卡片的反馈](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/issues/1578)。
- [范围更新实现](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/v1.0.74/internal/shortcut/doc/range_delete.go#L28-L54) 支持按顶层首尾块替换 Markdown。范围写入没有 expectedRevision 条件，快照后重读仍不能排除最后一次检查之后的并发编辑。验收期间避免并发编辑。

## 项目集成

WW 从刷新后的 4386b6e 创建独立工作区，合并提交 a02be1b 引入 59ae3a5。Communications 在已注册的独立文档同步工作区另开分支 `obs/dingtalk-doc-attachments/communications-service`，以 1d05d192 为基础，合并提交 f3131f46 引入 ef4e01ee，功能提交 ed0ae3d5，审查记录 0189。检查时两个恢复提交都未合入各自的 origin/main。未改两边主检出及原恢复工作区。

[项目 Skill 调用示例](../../paseo-plugin/skill-packages/dingtalk-resources/references/resources.md#正文附件) 使用同一服务、会话和授权。新建 Markdown 和附加原件分两次写入。文档创建成功但附件未确认时保留链接与两份回执，报告部分完成。旧服务缺少能力时建议在编辑器中手动插入本地文件。目录链接只可作为另获同意的非原生替代。

只有 `verified` 且具有同一文档的 blockId、resourceId、原名和匹配下载证据时才确认文件。超时用原编号查回执，仅在有可信资源 ID 时可以核对未决插入。完全丢失标识时保留未决，不按文件名推断，不重发。服务不向调用方返回 OSS 地址。同步时对文末连续原生附件保留原块，回读匹配正文和原块、资源、名称序列。无法可靠划分范围、嵌套、夹在正文间或发现结构变化时停止。手动编辑 JSONML 仍需保留原有富文本结构。

## 可复核结果

| 层次 | 验收结果 |
| --- | --- |
| 官方二进制离线预演 | 从[官方发布页](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/releases/tag/v1.0.74)取得 Darwin arm64 包并比对 checksums.txt。临时 HOME 下用 dry-run 验证创建、插入、下载路径、范围更新。22 字节脚本识别为 application/octet-stream，含脚本的 ZIP 识别为 application/zip。未执行平台写入或下载。 |
| WW 单测 | 类型检查和 82 项 Node 测试通过。覆盖 Markdown 交付、已有文档、真实 ZIP 字节、权限与执行模式、越界文件、符号链接、旧服务、错名暂存、伪造摘要、掉线、换编号防重、原回执恢复。npm pack 预演含技能和宿主实现。 |
| 隔离真实宿主 | 实际 Paseo 加载当前插件及共享 Skill，安装后调用器经会话网关提交脚本并校验模拟回执。11 项检查通过，页面错误为空，宿主退出码 0。Agent、Communications、钉钉均为夹具。 |
| Communications | 真实 Go 暂存、SQLite 回执和子进程适配器调用模拟 DWS。33 个顶层用例及定向 go vet 通过。权限申请 PostgreSQL 子例因无隔离配置跳过。覆盖拒绝下载、同长度篡改、错误块、部分插入、范围更新丢回执、附件被替换及恢复回归。 |
| 真实平台 | 未验收编辑者写入、租户文件类型策略、客户端卡片渲染、其他读者下载或生产升级。 |

```sh
npm --prefix paseo-plugin run typecheck
node --experimental-strip-types --test --test-concurrency=4 paseo-plugin/tests/{project-dingtalk-resources,dingtalk-write-recovery,workspace-skill-read-timeout,workspace-skills,communications-skill-*,local-skills,mcp-router,mcp-tools,session-environment,agent-identity,mcp-configuration,basic-reads}.test.ts
node --experimental-strip-types paseo-plugin/scripts/verify-workspace-skills-ui.mjs
(cd paseo-plugin && npm pack --dry-run --json)
```

## 项目级 Skill 同步

2026-12-28 复核时，两个仓库的 origin/main 均未包含附件提交。本机安装的 WW 0.57.2 随附 dingtalk-resources 1.3.0，当前 WW 工程没有启用该项目 Skill。未改生产插件或项目开关。

使用本机插件的 1.3.0 原始包文件与调用器，在临时项目中通过项目所有者安装并升级至 1.5.0。逐字节比对 SKILL.md、references/resources.md 和 scripts/call.mjs，复查时没有重复升级。模拟账号、默认目录和只读策略保持不变。新增回归覆盖未启用项目不自动安装。隔离 Paseo 在子仓启动会话时，实际注入的指令包含 documents.attach 和共享 SKILL.md 路径，项目根目录的包也包含附件下载校验说明。Agent 和服务使用夹具。

正式升级顺序为 Communications 服务、WW 插件、重新打开已启用项目的会话。需确认服务声明 documents.attach 且会话绑定为新版本。仅修改技能说明不能提供新写入能力。

## 后续真实验收条件

获准在隔离租户测试后，使用[测试文档](../../paseo-plugin/tests/fixtures/dingtalk-doc-attachments/plant.md)和[无敏感脚本](../../paseo-plugin/tests/fixtures/dingtalk-doc-attachments/plant_sample.py)。脚本 SHA-256 为 `058ac83ddb7d915ba878605b4e5d22a4b8be999648aabdb7230312e280518eab`。分别测试已有文档插入和新建后附加，脚本与 ZIP 分开测。ZIP 以实际生成的原件摘要为准。

以读者身份仅打开文档链接，确认卡片真实显示并可下载，比对文件名、长度和 SHA-256。受限读者应被拒绝。更新文档正文，重新核对链接、附件数量、原块和资源 ID，再从读者端下载验算。空卡片或摘要不符都不可判通过。不要重复插入或擅自放宽权限。
