# 按需调用

所有动作传给同一个 `scripts/call.mjs`，JSON 为 `{action,input}`。无需传账号、服务地址、密钥或 HTTP 路径；由宿主绑定并核验当前会话。

- `capabilities`：当前账号、available、只读 operations、writeOperations 与 inputSchema，不读取文档。
- `read`：input 为 `{url,operation,input?}`。inspect 判断节点；fetch 读 Markdown、HTML 静态文本及文本文件；elements 读 JSONML/HTML 元素；access_info 查询真实可申请角色与审批人。
- `sheets.list` 通过 read 调用；`sheets.read_range` 的 input 需要 sheetId 和 rangeAddress，最多 10,000 单元格。
- `tables.list` / `tables.describe`（tableId）；`records.list`（tableId，可加 query/cursor/limit/filters/sort/fieldIds，单页最多100）/ `records.read`（tableId、recordId）。以 capabilities 返回 schema 为准，分页面读取。
- `folders.list` 通过 `read` 调用，url 为父文件夹链接。input 可传 `{limit?,cursor?,workspaceId?}`，默认每页 20 项，最多 50 项。通过 material 读取冻结的文件及目录列表和下一页游标。核实创建结果时可只读查看父文件夹，未知写回执仍只查原 requestId。
- `original`：input 为 `{url}`，原件上限20 MiB。返回材料标识，不向模型返回带签名下载地址。
- `material`：input 为 `{materialId,offset?,length?}`，读取已冻结来源的文本或原件 base64 分块，每次最多24 KiB。原件可用通用脚本解码保存后交给已有文件解析工具，不能执行未知文件。材料按账号、会话隔离。

读取结果检查 state、readable、diagnostic、nextAction。permission_required 调 access_info；app_permission_required 到服务管理端配置应用权限；login_required 到服务管理端重新授权当前来源。unsupported_type 明确保留缺口；file_available/textAvailable=false 取 original 后使用文件解析。HTML 元素可能截断；需要完整证据时取原件。materialId 指向冻结结果，不因后续刷新扩大材料选择。

# 独立申请

用户选择真实角色与审批人后，`access.prepare` 的 input 为 `{url,requestId,role,approverIds,reason,notifyMode?}`；宿主校验平台返回值并生成待确认项，不提交。ask 策略下提示用户打开「设置 → 钉钉文档与文件 → 权限申请」确认；deny 策略不允许申请。

`access.submit` 仅传 `{requestId}`，提交已由用户批准的精确内容。`access.receipt` 仅传 `{requestId}` 查询原操作；未知回执不重发。已知 operationId 时查询原操作；缺 operationId 的未知提交按原来源和 requestId 只读找回；宿主以 query 参数编码原编号，保留斜线、点段、加号及中文。查询不要求当前来源仍启用或账号仍有效，但返回的原来源、账号、链接和申请身份必须匹配。提示 `skill_receipt_service_upgrade_required` 时，服务未提供完整原申请身份或参数，须更新到新版服务后再只读查询；不采纳缺字段的旧回执。404、旧服务未支持或断线仍保留未知，稍后只能再次只读查询，不能用重复 POST 恢复。没有申请回执不阻止只读查询。submitted 不等于批准；获权后补读原 URL。

提示 `skill_access_requires_execution_mode` 时，当前宿主处于规划模式或不能证明可执行；请用户通过原生界面选择执行后再提交已确认的草稿，不替用户切换模式。只读操作仍可继续。

资料读取与原件下载的单次服务等待为75秒，通用调用器会有界等待结果（最多180秒），不会重复发起读取。其余操作保持原有等待时间。出现限流诊断时保留 retryAfterMs，不立即循环重试。提示 `skill_package_update_required` 时，更新 Workbench 后重新打开原会话；不要改用旧调用器绕过。

# 编辑与上传

项目开启「编辑与上传」且当前会话处于执行模式后可用。所有动作保持同一个请求编号直到结果明确，不循环重发。

- 创建文件夹：确认 capabilities 的 writeOperations 包含 folders.create，再用 `write`，input 为 `{requestId,operation:"folders.create",url:"<父文件夹链接>",input:{name,workspaceId?}}`。名称最多 50 个字符。省略 url 时使用项目默认位置。workspaceId 以服务返回的 schema 和目标范围为准。旧服务缺少此能力时，仍可按其已声明的能力编辑和上传。
- 创建在线文档：`write`，input 为 `{requestId,operation:"documents.create",url:"<文件夹链接>",input:{name,content}}`，或用 `contentFile:"相对路径.md"` 代替 content。省略 url 时使用项目默认位置。
- 追加 Markdown：`write`，input 为 `{requestId,operation:"documents.append",url:"<在线文档链接>",input:{content}}`，也支持 contentFile。追加前后会读回核对原内容和新增内容。
- 修改在线文档：先用 `read` 的 documents.elements 读取 material 中的完整 JSONML 与 revision，编辑本地 JSON 后 `write`，input 为 `{requestId,operation:"documents.update",url,input:{expectedRevision},contentFile:"编辑后的.json"}`，文件为 `{jsonml:[...]}`；也可直接在 input.input 中传 jsonml。单次 JSONML 上限24KB，保持单次原子覆盖；较大更新应拆成用户认可的有界改动。仅修改预期节点、保留未知属性。平台版本冲突不会写入，重新读取并审阅差异后再提交新操作。
- 上传原文件：`upload`，input 为 `{requestId,filePath:"reports/report.xlsx",url:"<文件夹链接>"}`。支持 Markdown、Excel 等，20MiB 上限，字节不转换。创建新文件，不自动覆盖同名文件。知识库文件夹若未返回 workspaceId，可在 input.input 传 workspaceId。
- 移动节点：在 capabilities 声明 files.move 时用 `write`，input 为 `{requestId,operation:"files.move",url:"<源节点链接>",input:{destinationUrl:"<目标父文件夹链接>",workspaceId?}}`。
- 重命名节点：在 capabilities 声明 files.rename 时用 `write`，input 为 `{requestId,operation:"files.rename",url:"<源节点链接>",input:{name}}`。名称最多 200 个字符。移动和重命名都必须提供源链接，默认文件夹不会作为源。
- 查询写入结果：`write.receipt`，input 为 `{requestId}`。只查询原服务回执；断线、重启或404都不应换编号重发。

contentFile/filePath 必须是当前会话目录内的普通文件，不接受符号链接。写入返回 verified/failed/uncertain 状态；failed 的诊断表明已拒绝或未发送，uncertain 不能当作失败重试。在线文档创建/追加最多256KiB UTF-8。Markdown 整篇覆盖不提供原子版本校验，因此不开放；需要整体编辑时使用读回的 JSONML，或按原 Markdown 文件上传。
