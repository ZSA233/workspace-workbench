# Workbench MCP 会话入口维护

Workbench 只提供当前安装插件的 `workspace-workbench` HTTP MCP 入口，外部客户端也使用 HTTP。stdio 启动脚本与分发器不再实现或打包；旧配置只作为迁移输入识别并停用。交互式会话使用同一工具目录；旧执行会话和 Reviewer 角色只保留连接检查，不回退为交互式权限。遗留项目级 stdio 配置与自动注入同时存在，会重复注册同名功能，并可能使模型选中缺少会话身份或过期的实现。

## 配置所有权与迁移

- 创建时合并可确认属于 Workbench 的旧配置为唯一入口。宿主会把恢复时的 runtime 配置与已保存的 Agent 配置叠加：已有创建 token 的会话复用已保存入口，无 token 的旧会话才贡献唯一 runtime 入口，不能同时写两处。所有权由本机 Workbench HTTP 标记或 stdio 入口所在包的身份确认，不按名称删除无关服务。
- 唯一名称被无关服务占用时报告 `workbench_mcp_name_conflict`，保留原服务，不能继续制造新别名。与已移除入口绑定的旧预批准项一并清理，避免宿主根据权限项重建空入口；不扩大权限。
- 对注册项目及会话目录继承链里的 `.codex/config.toml`，只停用已确认属于同一项目的旧 Workbench 服务。原文备份保存在项目状态的 `mcp-config-backups/`，权限为 `0600`；保留其他服务、注释及配置字段，不把会话 token 写入项目文件。符号链接、异常布局和并发修改不进行强制覆盖。
- `agent.bridge.autoInject=false` 保留其显式选择。禁止重新增加 stdio MCP 适配器或兼容启动入口；外部客户端也必须使用同一个 HTTP 网关。
- 对正在执行任务的会话，等待下一次正常开启或空闲后通过宿主重载，保留原生线程、历史、模式和会话 ID；不批量杀进程、归档、发送提示或重放交接。
- 宿主更新可能先启动新插件进程，再落盘新安装目录并清理旧 checkout。网关每次启动重试都重新解析当前安装路径，保留原有 URL 和 key；不能把第一次读取到的旧目录固定在整个插件代际内。

## 来源与关联

连接检查必须区分服务健康、请求是否携带 token，以及该 token 是否匹配项目内保存的精确会话身份。健康检查成功不能替代来源校验。原生会话创建 Workspace 时传递已验证来源；无会话身份的独立 Git 创建仍受支持，但结果明确返回 attribution 缺失和后续入口提示，不要求重新创建已有 Workspace。

历史创建者保持原记录。缺失来源的 Workspace 只能根据明确的成功创建回执及对应会话日志补充会话关联，使用既有 `session.associations.save` 接口并保留审计收据；不能按目录、时间接近或名称猜测，也不能把关联伪装为原始创建者。

## 验收

隔离 Paseo home、项目注册表与真实临时 Git 仓库，覆盖旧 stdio 配置、已保存的 HTTP 配置、重复恢复、连续两次插件更新、无关同名服务、并行同目录会话和退役 Reviewer／worker 凭据拒绝。断言有效 Workbench 入口只有一个，工具名称唯一，创建记录指向正确会话，自动关联可见，原生线程／历史／模式保留，配置迁移有可回读备份且重复执行不再修改。

`WORKBENCH_LIVE_MCP_IDENTITY=1` 运行真实 Paseo 与 Workbench HTTP 网关，原生 Codex 进程使用本地协议夹具。会话重新打开时，夹具对 `thread/backgroundTerminals/list` 返回空的 `data` 数组和空游标，让宿主完成终端恢复流程。检查旧线程在两次重载后的正常回合能否继续使用唯一的当前入口。该验证不调用模型，也不调整生产会话的权限或工作模式。

发布包验收断言 `mcp.mjs` 和 `shared/mcp-dispatcher.mjs` 不存在；工具目录、角色范围和初始化通过实际 HTTP 网关验证。旧配置迁移夹具仅保存旧包身份与配置数据，不提供可执行的 stdio 服务。Git、后端协议测试和宿主 Agent 的进程输入输出与 MCP 传输无关。

工具目录在 `tests/mcp-tools.test.ts` 验证公共名称、角色范围、短描述和序列化规模。新增功能先复用既有入口，目录增长需要明确评审；不重复每个工具的公共说明，不默认 `alwaysLoad` 全量工具。目录字符数、注册工具数与实际模型 Token 消耗分别报告，不把配置数量或磁盘旧版本数量当作每轮上下文成本。
# Optional Workspace purpose guidance

The existing create tool accepts additive purpose/source metadata. The same session-owned HTTP MCP entry supplies these fields and advisory results; no extra MCP server or mandatory workflow step is introduced. See [Workspace purpose and guidance](workspace-purpose-guidance.md) for defaults, instance identity, test carriers and production scope.

## 按项目启用的技能调用

工作区技能继续使用上述唯一 HTTP 网关。`workbench/skills/call` 是按需的通用宿主方法，不注册新的钉钉 MCP 或扩展全会话工具目录；项目设置统一启用，session-open 在注册 Workspace 的实际 cwd 自动准备技能文件和绑定环境，旧的逐 Workspace 安装保留兼容。请求仍核验同一项目、活跃会话身份、Workspace 实例、安装/配置修订与来源账号。更新后重新打开会话绑定当前修订；发现列表刷新和宿主 commands 的名称报告不能证明旧会话热加载内容版本。详见 [项目钉钉能力](project-dingtalk-resources.md)。

## 托管安装目录切换

Paseo 先启动候选包，随后更新安装路径。服务端打包时带入由 VERSION 生成的版本标记，网关每次启动时重新解析配置并核对包名及版本。切换期间由既有重试机制等待路径就绪，避免运行上一代网关。用量线程同样重新解析，卸载会取消等待。安装目录不进入已有会话的 HTTP 配置。
