# 工作区技能分发与钉钉资料读取

## 新 Skill 接入规范

**安装单位是项目（主工作区）。** 用户在「工具与技能 → Skills → 内置技能」看到当前项目根目录，每项技能提供一次安装和停用操作。安装后，该项目已有及未来创建的 Workspace、子仓和主工作区共用同一份文件。会话重新打开后加载最新状态。不能要求用户逐个选择目录。

1. 服务端用规范化的项目配置路径标识项目，通过 `ProjectSkills.area` 计算安装位置。配置在 `<主工作区>/.workspace-workbench/project.json` 时，文件放在 `<主工作区>/.agents/skills/<id>/`。配置直接位于主工作区时取配置父目录。不能从调用者的 cwd、仓库路径或宽泛的 sourceRoot 推断安装位置。
2. 在 `paseo-plugin/skill-packages/<id>/` 提供 `manifest.json`、`SKILL.md` 和声明的脚本或参考资料，在 `server/workspace-skills/packages.ts` 登记 ID。更新版本和发布归档检查。文件中不得包含凭据、开发机检出路径或固定的宿主会话信息。
3. 安装使用项目所有者、修订号和逐文件摘要。只写主工作区一份。独立 Skill 的管理接口只接收项目、包名、操作和修订号，拒绝旧客户端传入的 Workspace 或目录目标。首次安装必须由用户触发。插件升级、状态查询和打开会话都不能自动启用。
4. 独立 Git 根可能截断原生技能发现。交互会话打开时校验项目归属和包完整性，通过临时追加指令引用同一份绝对路径。保留现有指令和会话实际工作目录，不复制文件、不改变权限或模式。其他项目和独立登记的嵌套项目不继承。
5. 停用仅移除可确认归属且摘要匹配的文件，保留用户修改、额外文件和无法确认归属的路径。v0.53.0 的单目录安装不自动升级为项目启用。用户明确安装后，核对旧记录的项目、Workspace 实例、路径和摘要，再清理旧副本。保留项在设置中提示。

### 验收清单

- 在非 Git 主目录和两个独立子仓验证。安装前已存在的 Workspace、安装后新建的 Workspace 使用同一份主目录文件，子目录没有副本。
- 验证其他项目和嵌套项目隔离，旧请求、过期修订、符号链接和用户改动不能导致覆盖或误删。
- 关闭 MCP 自动注入，独立 Skill 仍能被会话发现。单独验证宿主托管型技能原有的账号、权限和回执边界。
- 在隔离 Paseo 环境运行 `node paseo-plugin/scripts/verify-workspace-skills-ui.mjs`，检查内置技能区、项目路径和单次安装、停用流程。不得出现工作区选择器。

## 运行依赖

「工具与技能 → Skills」按包清单区分运行方式。插件内置包在 `server/workspace-skills/packages.ts` 登记 ID，由 `manifest.json` 列出需要安装的文件。未声明运行方式时按独立包处理。安装器只写入清单内允许的文件并记录摘要。托管调用器只为显式声明 `runtime: workbench` 的包提供。

- `standalone` 通过 `workspace.workbench.local-skills` 管理项目安装。无需在线 Agent、会话令牌、Communications 账号或 MCP 注册。移除文件不会撤销外部服务的权限。
- `workbench` 保留已有项目配置和宿主授权。钉钉读写使用项目的 Communications API 地址，浏览器 publicUrl 不影响 API 请求。服务令牌、账号绑定、宿主规划状态与写入回执由既有模块管理。API 可以位于本机，或使用 HTTPS。可信局域网也可以在原有服务地址字段显式填写 HTTP 私有 IPv4 地址（10/8、172.16/12、192.168/16），支持自定义端口和路径前缀。HTTP 明文传输令牌和资料。局域网请求直连该地址，不走环境代理、不跟随重定向、不回退到其他地址。切换服务地址时需要重新提供该服务的令牌，浏览器公网地址仍要求 HTTPS。宿主授权与 API 网络路径彼此独立。

### 蓝湖

在当前项目的「内置技能 → 蓝湖原型与设计稿」点一次「安装」。主工作区、已有和新建的子工作区共用 `.agents/skills/lanhu-mcp/`。

Node.js 20+ 脚本只连接同一台机器的 `http://127.0.0.1:18013/mcp`。蓝湖服务和登录由外部部署管理。六个读取操作都接受蓝湖分享短链。脚本先清理复制时附带的 HTML 空白，调用 `lanhu_resolve_invite_link`，再从 `share_redirect` 提取实际项目链接。MCP 有时会返回 `partial_success`，此时仍须验证最终地址为蓝湖 HTTPS 项目链接且存在 pid。保留原链接指定的文档、页面与版本。可单独使用 `resolve` 操作得到长链。脚本不发送留言、不操作成员或主动点击加入项目。可在主工作区运行以下检查，工具发现成功不代表具体文档有权限。

```sh
node .agents/skills/lanhu-mcp/scripts/call.mjs '{"action":"check"}'
```

可用 `WORKBENCH_LIVE_LANHU=1 node paseo-plugin/scripts/verify-live.mjs` 在隔离的 Paseo 中创建临时 Workspace、安装、清空脚本环境后查询本机工具、移除并卸载插件。

## 钉钉历史设计

> 以下记录旧版按 Workspace 安装的兼容实现。当前入口及启用方式已改为项目统一配置，见[项目钉钉能力](project-dingtalk-resources.md)；旧 RPC 和安装所有权保留兼容，不再作为主要配置流程。新版包为1.1.0，支持有界写入等待、版本编辑和原件上传。


## 产品入口与所有权

Workbench 的设置菜单新增「工作区技能」。选择目标 Workspace 和实际 Agent cwd 后，可安装/更新、配置来源账号与申请策略、核验、停用和移除。界面复用现有设置的 Dialog、Button、Choice、Section、Card、Badge、主题颜色和间距；长路径可换行，移动端使用同一有界对话框。

插件正式包包含 `skill-packages/`。`dingtalk-resources` 是首个包（1.0.2 支持组合读取的较长等待）：manifest、简短 SKILL.md、按需参考和通用调用脚本由 Workbench 维护。另一台机器安装同一版本 Workbench 后即可从设置安装同一个包，不读取开发 checkout，不依赖跨机器复制或全局技能目录。

安装位置为 `<实际 cwd>/.agents/skills/dingtalk-resources/`。单独选择多仓库容器或各 checkout，不能假定它们是同一 cwd。服务端根据 Workspace roster 和当前宿主会话固定可选目录、canonical cwd 与 Workspace instanceKey，排除其他 Workspace 的共同上级及包含配置 treesRoot 的目录，避免后续创建的工作区继承技能。单仓项目的主 checkout 如果包住受管 worktrees，同样应选择受管工作区或安全的实际子目录。

清单放在项目 `stateRoot/workspace-skills/`，保存包版本、配置修订、Workspace 实例和逐文件 SHA-256。安装不会接管已有同名用户文件，符号链接不跟随。更新先撤销旧授权，记录自有文件后逐个写入；部分失败保持停用。停用先撤销授权，再只移除摘要仍匹配的自有文件。修改文件及额外文件保留并显示原因；移除不删除历史材料/回执，保留有用户修改的清单。空目录可以保留。保留了用户修改的 SKILL.md 时，原生发现可能仍看见它，但宿主调用已被撤销，界面明确显示这一状态。

## 会话调用与生效证据

沿用已有 session-owned Workbench HTTP 网关和项目/会话身份，不增加工具目录或钉钉专用 MCP。通用脚本读取宿主 session-open 注入的 `WORKBENCH_SKILL_GATEWAY`，通过 JSON-RPC `workbench/skills/call` 访问 `workspace.workbench.skill-call`。地址只接受回环固定 `/mcp`；长期通讯服务密钥、DWS 凭据不出宿主/服务端，不写入技能文件或模型指令。此调用是按需 HTTP 方法，不是工具目录中的隐藏业务 schema。

宿主每次 session-open 为已启用且完整的包记录精确 cwd、Agent ID 和安装/配置修订。安装、更新、重新启用、改配置后，既有 binding 不再匹配。设置显示「需重新打开会话」，用户用宿主原生入口重新打开；插件不自动发消息、不重放任务、不改变模型、thinking、权限预设或规划模式。停用时无需等待会话重开，调用立即拒绝。每次调用重新核验活跃身份、cwd、Workspace 实例、文件摘要、安装修订、连接修订和来源账号；权限提交前再次读取宿主规划状态，仅明确 execute 可提交，plan/unknown 拒绝，只读操作不受此限制。

证据分开显示：

| 状态 | 证明与限制 |
| --- | --- |
| 自有文件完整 | 清单及文件 SHA-256 匹配，不等于 Agent 已加载 |
| 已找到技能 | 本机 Codex app-server 的 `skills/list {cwds:[cwd],forceReload:true}` 返回精确 SKILL.md、repo scope、enabled；独立探测不启动模型回合 |
| 调用器已绑定 | 宿主在本修订安装之后的 session-open 绑定了该会话，不证明模型已选择技能 |
| 会话已找到技能 | 宿主实时 commands 返回 skill 名称；接口不返回文件路径或内容版本，不据此声称已热加载 |
| 尚未核验/其他引擎 | 不推断与 Codex 相同的发现或生效行为 |
| 账号可用 | capabilities 的账号与绑定匹配且 available；具体文档仍需检查业务状态 |

发现探测有时间、输出预算并回收自己的子进程；会话查询有分页及超时，不轮询、不扫描全量 Git 状态。未启用工作区没有此技能或调用器授权。

## 服务契约与证据材料

Workbench 复用 `CommunicationsConnection`、现有档案连接与 Bearer 认证，保留 endpoint 中的网关前缀，使用 `/v2/archive/` envelope 适配服务的 archive API。服务拥有 DWS 登录、当前来源账号、文档读取/下载、平台权限查询与申请、持久操作回执。Workbench 不导入外部服务代码。

读取和下载的服务 HTTP 等待为 75 秒。保留 `diagnostic.retryAfterMs`，不自动重读。读取、下载、写入、上传和 `write.receipt` 通过原网关取回短期任务，最多等待 180 秒。轮询只取本机结果，不重新发起远端请求。取回时核验原 token、Agent、cwd、工作区实例、安装和配置修订以及连接状态。最多 4 个在途任务和 32 个保留结果。权限申请单独处理，提交不重发。

下面路径相对 `libraries/{lib}/sources/{sourceId}`：

- GET `dingtalk/capabilities`：当前 sourceAccountId、available、operations、inputSchema；只在设置核验或能力调用时读取，不访问文档。
- POST `dingtalk/read`：宿主固定 sourceAccountId，Agent 传 url、operation、input。只接受 documents.inspect/fetch/elements/access_info、folders.list、sheets.list/read_range、tables.list/describe、records.list/read 十一个只读操作。表格范围最多 10,000 单元格、记录分页最多100等具体输入由服务返回的 schema 和服务验证负责；Agent 按需选取操作和范围。
- GET `dingtalk/original`：传 URL/固定账号，最多20 MiB，按原始字节保存，不向模型暴露签名下载地址或请求头。
- POST `dingtalk/access-requests`：独立申请，不能经 read 绕过。
- GET `libraries/{lib}/capability-operations/{id}`：已知 operationId 时只读查询原操作回执。
- GET `dingtalk/access-requests?requestId=…`（ReadSourceDocumentAccessRequest）：缺 operationId 时，以原 lib/sourceId/requestId 查持久申请回执，使用 URLSearchParams 将原 requestId 编码为 query 参数，不拼入路径，以保留斜线、点段、加号和中文；不重新查询平台或依赖来源当前启用/登录状态。

只支持服务契约接受的 `https://alidocs.dingtalk.com/i/nodes/<node>` 资源链接，查询/fragment 不改变权限申请目标。其他类型链接返回明确缺口。

每次 read 冻结返回的原始 JSON（包括失败状态），每次 original 冻结字节，保存在 stateRoot 下按配置/账号/Agent 隔离的材料目录。返回 materialId、摘要、哈希、原 URL、sourceId、sourceAccountId、节点、version/updateTime、观察时间和业务状态。正文摘要有界，大材料通过 `material` 按 ID 读取最多24 KiB base64 分块；没有任意路径读取。材料是源证据，不混入模型解读；刷新新读产生新 materialId，不扩展已有材料选择。可由采集 Agent 关联到蓝湖任务或通过通用文件工具解析原件。

`state/readable/diagnostic/nextAction` 决定结果：permission_required 是文档访问问题，app_permission_required 是应用缺权，login_required 是来源登录失效，unsupported_type 保留未支持缺口，file_available/textAvailable=false 需下载原件。HTTP 200 本身不代表已读。缺口不阻止处理其他材料；获权后重新读取原链接补齐，旧证据保留。

## 在线文档正文附件

项目级 `dingtalk-resources` 1.5.0 在服务声明 `documents.attach` 时支持附件。使用既有 `write` 动作，指定在线文档 URL、稳定的 requestId 和本地 filePath。上传到目录仍由 `upload` 负责。创建 Markdown 和插入原件各有回执，前一步验证成功后才使用其链接执行下一步。用户只需要分享该在线文档链接。安装、身份、执行模式、写入授权和文件上限保持不变。

服务按文档、正文块和资源标识定位附件，使用绑定账号回下载。宿主核对服务请求与原账号、原链接及暂存 ID，再将文件名、下载字节数和摘要与暂存前的本地身份比对。服务没有声明能力时不尝试上传。超时按下节查询原回执。不能确认的附件写入会拦截同文档的其他写入。

`documents.sync` 对可识别的文末连续附件保留原块，使用版本快照和正文范围替换，回读正文及附件标识。嵌套或夹在正文间的附件须人工处理。旧服务与单独的 `documents.update` 不具备此项同步保护。升级与回退前核对未决写入，避免旧服务全文覆盖带附件文档。见[接口、限制和验收记录](../verification/dingtalk-doc-attachments-20261228.md)。

## 写入回执恢复

`dingtalk-resources` 1.4.0 配合 communications-service 的审查记录 0187。升级顺序为服务、Workbench、项目共享技能。项目升级后按当前会话授权重新打开。未声明 `independentFolderChildren` 的服务保持原目录限制。

1. 同请求编号须匹配原身份，超时不得另起一次写入。用 `write.receipt` 查原编号。宿主先通过 `dingtalk/writes` 取得服务回执，逐项比对资料库、来源、账号、编号、操作、链接与原始参数。404、身份变化或仍在执行时不调用核对接口。
2. 若为 uncertain，宿主在允许写入的执行会话中调用原操作的 `capability-operations/{id}/reconcile`。此请求只回读资料和更新回执。原始写入接口不会被重放。仅创建文档可以明确提供候选 observedUrl。服务仍负责核对位置、时间、名称及正文。
3. 完整同步丢失结果时，服务比较原链接的完整 Markdown。若返回 `verification.observedOnly`，只能证明当前正文匹配。不能推断恢复点已保存。新授权的不同正文同步会先尝试确认原操作，确认不了则返回原编号并停止。
4. 原目录仍有待确认的创建或上传时，仅允许名称明确、与待确认子项不同的独立任务。进行中的请求、同名和未知名称继续拦截。晚到的响应不能把已归档的终态恢复为待处理。

回退前先用原编号核对待处理请求，保留回执目录及服务侧待确认名称记录。旧服务不识别这些名称记录，因此在仍有此类记录时先停用相关写入。不要手动删除记录或重发不确定的请求。

## 独立权限申请

策略目前支持 `ask`（默认逐项确认）与 `deny`（禁止申请），不提供未经约束的自动申请模式。

`access.prepare` 校验平台实时 `availableRoles[].roleId` 与 `approvers[].userId/canNotify`，要求明确角色、审批人、理由、requestId、可选通知方式；不默认选第一人、不提高角色、不发送通知。设置的「权限申请」页展示精确链接、账号、会话、角色、审批人、理由、通知方式和 requestId。允许/拒绝只修改该 Agent 的精确草稿，不直接提交。默认界面展示文档、权限、审批人姓名（平台提供时）、理由及会话标题；原申请/会话/审批人 ID 和回执放在可展开详情中。已知权限显示中文和原值，无姓名不编造，原身份与提交参数保持不变。

原会话通过 `access.submit {requestId}` 提交已批准草稿；提交前重查平台角色/审批人及宿主执行模式。宿主先把状态持久化为 sending，再跨越网络边界。任何丢失响应、崩溃中的 sending、异常回执均按未知处理，不自动重发；相同资源仍有未决回执时也不能换 requestId 重发。新配置或另一个会话不能读取/批准其他 scope 的材料或草稿。只有 `access.receipt` 进行只读回执查询，不以本地批准标记认定平台已授权。submitted 仅表示提交，approvalState 仍是 unknown，Agent 需补读验证获权。

在网络中断且未收到 operationId 的情况下，`access.receipt` 对原来源调用 GET `dingtalk/access-requests?requestId=…`；已知 operationId 继续使用 capability-operations 路径。查询核验原资料库、来源、账号、URL、requestId、申请操作类型、原角色/审批人/理由/通知方式及已有操作 ID，所有 POST、operationId GET、requestId GET 回执均要求完整身份及 request 参数；本地 notifyMode 以 `||''` 归一。缺字段报告 `skill_receipt_service_upgrade_required`，需更新服务后只读查询；字段不符报告身份或申请参数冲突，均不采纳为本次成功。匹配后保存原 ID 和回执。原会话的本地草稿、授权范围和身份仍须匹配；查到回执不产生新的用户批准，也不授予其他会话提交权限。回执查询不调用 capabilities，因此当前来源已停用、账号失效或切换不妨碍核对原申请；普通资料读取继续校验当前账号。HTTP 404、v2 HTTP 200 但业务 code=404/message=document_access_request_missing、旧服务不支持或网络失败仍保留 unknown，不能推断未提交；只可稍后重查 GET，绝不重复 POST。服务回执自身仍是 pending/unknown 时，本地也保持 unknown，不推断已提交或获批。

## 发布依赖与验证

此实现不启动/部署或重配 communications-service。服务所有者已发布后端0.2.363、Web0.2.360，包含 aee46fb6（API）、b1252931（接入说明）、666a508c（ReadSourceDocumentAccessRequest 只读恢复和完整 request 投影），以及4abe0edc的逐步准入等待、587ef14e的启动修复、c088800d的只读外层60秒时限。Workbench0.31.1的75秒传输预算适配该服务；旧环境接口不支持时仍明确报不可用。

最终真实只读回执和运行插件核验见[组合读取验证记录](../verification/dingtalk-read-timeout-20261209.md)。服务所有者已验证 inspect、fetch、elements、access_info、original 和 requestId GET 未找到分支；Workbench 本机验证实际配置连接和鉴权后的来源目录。有效回执找回、未知提交不重发仍为契约夹具证明，未发送真实权限申请或验证审批；不将这些证据合并解释为真实 Agent 自动选技全链路已通过。

验证命令：

```sh
npm --prefix paseo-plugin run typecheck
node --experimental-strip-types --test paseo-plugin/tests/workspace-skills.test.ts paseo-plugin/tests/mcp-router.test.ts paseo-plugin/tests/mcp-tools.test.ts paseo-plugin/tests/session-environment.test.ts paseo-plugin/tests/agent-identity.test.ts paseo-plugin/tests/mcp-configuration.test.ts paseo-plugin/tests/basic-reads.test.ts
node --experimental-strip-types paseo-plugin/scripts/verify-workspace-skills-ui.mjs
cd paseo-plugin && npm pack --dry-run --json
```

`verify-workspace-skills-ui.mjs` 复用实际插件的隔离 Paseo home/registry/Git 仓库验收，服务及 Agent 使用夹具。它不加载正常用户插件、不触碰正常项目注册表，也不提交真实权限申请。实际本地 Codex 的 repo discovery 与宿主模拟 Agent 的 commands 是不同证据；当前未宣称真实模型自动选技、已有运行会话热加载、其他引擎或真实钉钉全链路联调已通过。
