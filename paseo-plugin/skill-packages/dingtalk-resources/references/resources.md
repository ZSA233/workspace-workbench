# 按需调用

所有动作传给同一个 `scripts/call.mjs`，JSON 为 `{action,input}`。无需传账号、服务地址、密钥或 HTTP 路径；由宿主绑定并核验当前会话。

- `capabilities` 返回当前账号、available、defaultFolderUrl、只读 operations、writeOperations 与 inputSchema。
- `read`：input 为 `{url,operation,input?}`。inspect 判断节点；fetch 读 Markdown、HTML 静态文本及文本文件；elements 读 JSONML/HTML 元素；access_info 查询真实可申请角色与审批人。
- `sheets.list` 通过 read 调用；`sheets.read_range` 的 input 需要 sheetId 和 rangeAddress，最多 10,000 单元格。
- `tables.list` / `tables.describe`（tableId）；`records.list`（tableId，可加 query/cursor/limit/filters/sort/fieldIds，单页最多100）/ `records.read`（tableId、recordId）。以 capabilities 返回 schema 为准，分页面读取。
- `folders.list` 通过 `read` 调用，url 为父文件夹链接，省略时从默认文件夹开始。input 可传 `{limit?,cursor?,workspaceId?}`，默认每页 20 项，最多 50 项。结果 `state=listed` 时用 material 读取文件、目录和下一页游标。按相对路径逐级列出子目录。用户给简称时，先检查相关目录中是否有唯一匹配，存在歧义时给出实际路径供选择。
- `original`：input 为 `{url}`，原件上限20 MiB。返回材料标识，不向模型返回带签名下载地址。
- `material`：input 为 `{materialId,offset?,length?}`，读取已冻结来源的文本或原件 base64 分块，每次最多24 KiB。原件可用通用脚本解码保存后交给已有文件解析工具，不能执行未知文件。材料按账号、会话隔离。

读取和下载显式链接时使用绑定账号的平台权限，链接可以在默认目录外。检查 state、readable、diagnostic、nextAction。permission_required 调 access_info，记录哪些链接缺阅读或下载权限。app_permission_required 由服务管理端配置应用权限，login_required 由服务管理端重新授权当前来源。file_available/textAvailable=false 时取 original 后使用文件解析。HTML 元素可能截断。materialId 指向冻结结果，不因后续刷新扩大材料选择。

# 独立申请

用户要求申请后，使用 `documents.access_info` 返回的可申请角色和审批人。按所缺能力选择阅读或下载的最低权限。多个可用审批人需由用户选定。`access.prepare` 的 input 为 `{url,requestId,role,approverIds,reason,notifyMode?}`。申请理由最多 200 字。ask 策略下，在「工具与技能 → Skills → 待确认的文档权限申请」选择「允许本次申请」。deny 策略会拒绝申请。

`access.submit` 仅传 `{requestId}`，提交已由用户批准的精确内容。`access.receipt` 仅传 `{requestId}` 查询原操作；未知回执不重发。已知 operationId 时查询原操作；缺 operationId 的未知提交按原来源和 requestId 只读找回；宿主以 query 参数编码原编号，保留斜线、点段、加号及中文。查询不要求当前来源仍启用或账号仍有效，但返回的原来源、账号、链接和申请身份必须匹配。提示 `skill_receipt_service_upgrade_required` 时，服务未提供完整原申请身份或参数，须更新到新版服务后再只读查询；不采纳缺字段的旧回执。404、旧服务未支持或断线仍保留未知，稍后只能再次只读查询，不能用重复 POST 恢复。没有申请回执不阻止只读查询。submitted 不等于批准；获权后补读原 URL。

提示 `skill_access_requires_execution_mode` 时，当前宿主处于规划模式或不能证明可执行；请用户通过原生界面选择执行后再提交已确认的草稿，不替用户切换模式。只读操作仍可继续。

资料读取与原件下载的单次服务等待为75秒，通用调用器会有界等待结果（最多180秒），不会重复发起读取。写入、上传和 write.receipt 也使用有界等待。出现限流诊断时保留 retryAfterMs，不立即循环重试。提示 `skill_package_update_required` 时，更新 Workbench 后重新打开原会话；不要改用旧调用器绕过。

# 编辑与上传

项目开启「编辑与上传」且当前会话处于执行模式后可用。所有动作保持同一个请求编号直到结果明确，不循环重发。

- 创建文件夹：确认 capabilities 的 writeOperations 包含 folders.create，再用 `write`，input 为 `{requestId,operation:"folders.create",url:"<父文件夹链接>",input:{name,workspaceId?}}`。名称最多 50 个字符。省略 url 时使用项目默认位置。workspaceId 以服务返回的 schema 和目标范围为准。旧服务缺少此能力时，仍可按其已声明的能力编辑和上传。
- 创建在线文档：`write`，input 为 `{requestId,operation:"documents.create",url:"<文件夹链接>",input:{name,content}}`，或用 `contentFile:"相对路径.md"` 代替 content。省略 url 时使用项目默认位置。
- 追加 Markdown：`write`，input 为 `{requestId,operation:"documents.append",url:"<在线文档链接>",input:{content}}`，也支持 contentFile。追加前后会读回核对原内容和新增内容。
- 同步覆盖在线文档：从 capabilities 确认 documents.sync。用 `write`，input 为 `{requestId,operation:"documents.sync",url:"<已有在线文档链接>",contentFile:"报告.md"}`，或传 `input:{content}`。对同一个在线文档保存恢复点，再用本地 Markdown 全文替换正文，保留链接。线上独有的正文也会被替换。含附件时先看下节的保护条件。若目标链接未给出，先在目录中定位唯一的已有在线文档。目标未找到、有歧义或服务没有 documents.sync 时说明实际情况，等待明确目标或指示。
- 保留富文本结构的局部编辑：先用 `read` 的 documents.elements 读取 material 中的完整 JSONML 与 revision。编辑本地 JSON 后 `write`，input 为 `{requestId,operation:"documents.update",url,input:{expectedRevision},contentFile:"编辑后的.json"}`。文件为 `{jsonml:[...]}`，也可直接传 jsonml。单次 JSONML 上限 24 KB，仅改预期节点并保留未知属性。平台版本冲突时，重新读取并审阅差异后再提交新操作。
- 上传原文件：`upload`，input 为 `{requestId,filePath:"reports/report.xlsx",url:"<文件夹链接>"}`。支持 Markdown、Excel 等，20MiB 上限，字节不转换。创建新文件，不自动覆盖同名文件。知识库文件夹若未返回 workspaceId，可在 input.input 传 workspaceId。
- 移动文件或文件夹时，在 capabilities 声明 files.move 后用 `write`，input 为 `{requestId,operation:"files.move",url:"<源节点链接>",input:{destinationUrl:"<目标父文件夹链接>",workspaceId?}}`。
- 修改文件名或文件夹名时，在 capabilities 声明 files.rename 后用 `write`，input 为 `{requestId,operation:"files.rename",url:"<源节点链接>",input:{name}}`。名称最多 200 个字符。移动和重命名都必须提供源链接。
- 查询写入结果：`write.receipt`，input 为 `{requestId}`。先按原编号查询。执行模式且允许写入时，服务可对 uncertain 回执回读原目标，不会重发原操作。缺失、仍在发送、无权或核对不一致时保留未确认状态。断线、重启或 404 都不应换编号重发。
- 仅当 documents.create 缺少结果且已明确知道候选在线文档时，可在 write.receipt 的 input 增加 observedUrl。服务核对父目录、标题、创建时间及正文，不能只凭同名文件认定创建成功。
- 已中断的 documents.sync 若经正文核对恢复，result.verification.observedOnly 为 true。只确认当前完整正文匹配，不能据此声称找回了历史恢复点。仍为 uncertain 时，保留原请求编号并报告具体阻塞。
- 服务提供 independentFolderChildren 时，同目录不同名的独立新建或上传可继续。同名、未知名称和仍在发送的任务保持拦截。不通过改名重做结果未知的操作。

contentFile/filePath 必须是当前会话目录内的普通文件，不接受符号链接。写入可返回 verified、failed 或 uncertain。failed 的诊断表明已拒绝或未发送，uncertain 时只查询回执。在线文档创建、追加和同步最多 256 KiB UTF-8。同步以本地正文为准，JSONML 编辑才支持 expectedRevision 原子版本校验。

## 正文附件

先确认用户授权写入、项目允许编辑、会话处于执行模式、capabilities 声明 `documents.attach`。此操作只向指定在线文档正文插入一个原件，文件来自当前会话目录，最多 20 MiB。只需已有文档时，先 inspect 确认目标为 adoc，再执行第二步。随 Markdown 新建交付时，先确认同时支持 `documents.create`，分两次写入，各用一个稳定的请求编号。

1. 用 `{"action":"write","input":{"operation":"documents.create","requestId":"plant-doc-1","contentFile":"plant.md","input":{"name":"植物测试"}}}` 创建正文。等到 `state=verified`，取回执的 `result.url`。已有文档更新时改用 `documents.sync` 和已有链接。
2. 将下例链接替换为该在线文档实际链接。用 `{"action":"write","input":{"operation":"documents.attach","requestId":"plant-script-1","url":"https://alidocs.dingtalk.com/i/nodes/DOC_ID","filePath":"plant_sample.py"}}`。需要交付 ZIP 时改用用户选定的 ZIP 原件。不要自行更改后缀或把文件传入正文参数。

只在附件回执 `state=verified` 且 `result.verification.source=dws_media_download` 时报告已核对正文块及当前账号下载的原始字节。保留 blockId、resourceId、文件名、bytes 和 sha256。clientVisibility=unknown，其他读者的查看与下载权限需单独验收。只给用户文档链接，不分享临时资源地址，不自动改权限或对外发送。

任一步超时都用该步原编号查 `write.receipt`。正文已成功时不得重建文档。插入结果不明或下载不符时明确报告未确认，禁止重新插入。缺写入或下载权限时按权限流程处理。旧服务没有此能力时，可明确建议用户在钉钉编辑器中手动插入本地文件，再从读者端下载核对。目录上传加链接是单独的非原生替代，需另获同意。

后续同步先读完整 `documents.elements`。支持 `documents.attach` 的服务会保护文末连续的原生附件，只替换前面正文。遇到嵌套、夹在段落间或无法识别的附件布局时停止覆盖，保留原件。不要用强制覆盖或重传绕开保护。旧服务不得直接全文同步带附件的文档。
