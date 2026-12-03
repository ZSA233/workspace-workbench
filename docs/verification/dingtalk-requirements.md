# 钉钉需求接入验证

实现位于受管 Workspace `dingtalk-requirements` 的 Workbench 分支，基线 `b1fb2fdc99d9fb7d8853be6f5ede1493789e4a35`。配套服务位于通过已安装 Workbench 正式入口创建/复用的 `dingtalk-requirements-adapter`，基线 `774beb4c2856598eff41b68e405720d44bce18d0`。没有创建额外实施会话或改动主检出。用户随后授权合并发布；发布结果另行登记。

## 已通过

| 层次 | 检查与范围 |
| --- | --- |
| Workbench 类型 | `npm --prefix paseo-plugin run typecheck` |
| Node 协议与回归 | archive-requirements、archive-topics、topic-selection、topic-content、topic-session-choice、topic-target-choice、topic-material-snapshots、message-parts，106 项；包含需求 6 项，其余为共用链路及旧话题/TAPD 回归 |
| 服务契约 | API Blueprint check/generate，生成产物已纳入改动；受影响 capability/archive/API Router 的 Go vet |
| 服务 Go 定向 | Requirement 投影、模板映射、空标题、优先级、原始 richText 保留及 Unicode 图片位置；Capability 原字段、账号及资料库隔离、未知写入核对、取消/重启、工具授权；既有 DWS 固定命令/账号和 HTTP 鉴权路由用例 |
| 服务 Web | 类型、结构检查和 capabilityPresentation 的 2 项用例 |
| 实际隔离 Paseo 宿主 | `node --experimental-strip-types paseo-plugin/scripts/verify-requirements-ui.mjs` 加载当前实际插件；独立 Paseo home、项目注册表、临时 Git 仓库及随机端口；平台数据使用合成 HTTP 夹具，不是线上钉钉 |
| 浏览器 | Chromium 1440×1080 / 390×900，无页面异常；来源选择、空标题、多段说明、正文图片和独立附件、多选、搜索、空筛选页继续分页、批量状态写回、历史材料和目标回执、已有及新建原生会话发送 |

Node 的需求用例额外验证：连接范围和账号变化；原文及原件变化后副本不替换；重启后原件仍可用；空材料/重复引用/数量上限；重复正文图片位置分别选取；发送不修改原状态；未知投递不重发；未知状态写入先保存意图、停止后续条目、同请求只读返回、使用原 operation ID 核对；未知结果阻止新状态写入；原写入确认后来源变化仍能读取原回执并明确报告当前原表读回失败。

隔离宿主的合成状态写入仅两次，发送后写入计数保持两次；发送到已有和新建会话不会把原记录改成完成。截图和原始 report/host 日志保存在 Git 外的临时验证目录，脚本输出其位置。实际宿主使用合成模型协议进程，不表示运行过真实开发模型。

## 待验证

- 用户私有「小修改清单 / 需求池」当前模板的正式绑定，以及实际 DWS 返回结构、正文内图片原件、钉钉端状态写入/读回。这些未执行，不能用协议夹具代替真实平台验收。
- 原生手机设备；本轮是 390px Chromium 视口。
- 两仓库的正式部署、升级及线上现有会话核验由后续已授权发布过程补充；这里区分实施验收与发布验收。

没有向真实群发送消息、修改真实需求记录、扩大分享或应用权限，也未切换正常部署。旧需求原字段与 API、扩展 ID、会话发送和投递回执继续保留。

使用说明见 [钉钉需求来源](../design/dingtalk-requirements.md)。先在服务绑定当前字段，再在 Workbench 的「话题 → 需求」选择该配置，勾选后使用共用材料预览及发送；状态通过单条或所选需求的显式操作更新。
