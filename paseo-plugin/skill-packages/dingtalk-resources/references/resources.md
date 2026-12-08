# 按需调用

所有动作传给同一个 `scripts/call.mjs`，JSON 为 `{action,input}`。无需传账号、服务地址、密钥或 HTTP 路径；由宿主绑定并核验当前会话。

- `capabilities`：当前账号、available、只读 operations 与 inputSchema，不读取文档。
- `read`：input 为 `{url,operation,input?}`。inspect 判断节点；fetch 读 Markdown、HTML 静态文本及文本文件；elements 读 JSONML/HTML 元素；access_info 查询真实可申请角色与审批人。
- `sheets.list` 通过 read 调用；`sheets.read_range` 的 input 需要 sheetId 和 rangeAddress，最多 10,000 单元格。
- `tables.list` / `tables.describe`（tableId）；`records.list`（tableId，可加 query/cursor/limit/filters/sort/fieldIds，单页最多100）/ `records.read`（tableId、recordId）。以 capabilities 返回 schema 为准，分页面读取。
- `original`：input 为 `{url}`，原件上限20 MiB。返回材料标识，不向模型返回带签名下载地址。
- `material`：input 为 `{materialId,offset?,length?}`，读取已冻结来源的文本或原件 base64 分块，每次最多24 KiB。原件可用通用脚本解码保存后交给已有文件解析工具，不能执行未知文件。材料按账号、会话隔离。

读取结果检查 state、readable、diagnostic、nextAction。permission_required 调 access_info；app_permission_required 到服务管理端配置应用权限；login_required 到服务管理端重新授权当前来源。unsupported_type 明确保留缺口；file_available/textAvailable=false 取 original 后使用文件解析。HTML 元素可能截断；需要完整证据时取原件。materialId 指向冻结结果，不因后续刷新扩大材料选择。

# 独立申请

用户选择真实角色与审批人后，`access.prepare` 的 input 为 `{url,requestId,role,approverIds,reason,notifyMode?}`；宿主校验平台返回值并生成待确认项，不提交。ask 策略下提示用户打开「设置 → 工作区技能 → 权限申请」确认；deny 策略不允许申请。

`access.submit` 仅传 `{requestId}`，提交已由用户批准的精确内容。`access.receipt` 仅传 `{requestId}` 查询原操作；未知回执不重发。已知 operationId 时查询原操作；缺 operationId 的未知提交按原来源和 requestId 只读找回；宿主以 query 参数编码原编号，保留斜线、点段、加号及中文。查询不要求当前来源仍启用或账号仍有效，但返回的原来源、账号、链接和申请身份必须匹配。提示 `skill_receipt_service_upgrade_required` 时，服务未提供完整原申请身份或参数，须更新到新版服务后再只读查询；不采纳缺字段的旧回执。404、旧服务未支持或断线仍保留未知，稍后只能再次只读查询，不能用重复 POST 恢复。没有申请回执不阻止只读查询。submitted 不等于批准；获权后补读原 URL。

提示 `skill_access_requires_execution_mode` 时，当前宿主处于规划模式或不能证明可执行；请用户通过原生界面选择执行后再提交已确认的草稿，不替用户切换模式。只读操作仍可继续。

资料读取与原件下载的单次服务等待为75秒，通用调用器会有界等待结果（最多180秒），不会重复发起读取。其余操作保持原有等待时间。出现限流诊断时保留 retryAfterMs，不立即循环重试。提示 `skill_package_update_required` 时，在工作区技能设置中更新能力包并重新打开原会话；不要改用旧调用器绕过。
