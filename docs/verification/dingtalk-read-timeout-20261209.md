# 钉钉组合读取等待修复（2026-12-09）

通过 Workbench 创建受管开发 Workspace `dingtalk-read-timeout-20261209`，requestId 为 `workbench-dingtalk-read-timeout-20261209-v1`，基线为正式 v0.31.0 / `6146bb40da7107da548097d380bf9c5cd791e273`。沿用 GPT-6.1-Sol、thinking=max。根 checkout 的其他人未跟踪文档保持原样。

## 行为与边界

服务端组合读取允许60秒总预算，但原 Workbench 服务 HTTP40秒、通用调用器55秒及宿主 SDK60秒会提前结束。仅直接钉钉 `read` / `original` 的服务 HTTP 等待调整为75秒。其余操作（含申请预检、申请 POST、回执查询）维持原默认时限和未知回执规则。

长读取先创建绑定原 token、Agent、cwd、工作区实例和安装修订的临时工作，再通过短宿主调用取回本地结果，不重复调用平台。每次取回重新核验会话、文件、配置与原连接；其他 token 不能查询或取消。最多4项在途、32项保留、180秒到期；取消、过期与插件卸载撤销读取。冻结证据与摘要沿用原材料实现，`diagnostic.retryAfterMs` 原样保留。

随发布分发能力包1.0.2；选定工作区需要在设置中更新并重新打开会话。旧调用器收到明确更新要求，不能把后台工作的中间状态作为已读取材料。申请不使用此机制，submitted 仍不代表批准，未知回执仍仅按原身份 GET 查询，不重发 POST。

## 定向验证

类型检查通过。以下受影响 Node 测试 **37/37** 通过：

```sh
npm --prefix paseo-plugin run typecheck
WORKSPACE_WORKBENCH_PLUGIN_ROOT="$PWD/paseo-plugin" node --experimental-strip-types --test paseo-plugin/tests/workspace-skill-read-timeout.test.ts paseo-plugin/tests/workspace-skills.test.ts paseo-plugin/tests/mcp-router.test.ts paseo-plugin/tests/mcp-connection.test.ts paseo-plugin/tests/release-archive.test.ts
```

新增小型夹具使用虚拟时间验证75秒读/原件期限、过旧40/60秒窗口仍可完成、取消、其他 HTTP40秒默认、并发/保留/过期上限与卸载回收。实际通用调用器在子进程中经过70秒虚拟等待后取回材料，只启动一次远端读取；申请提交仍只有一次调用。原授权夹具补充 token 隔离、取回时重新检查连接、停用拒绝、旧调用器提示更新。原 requestId query 路由、完整申请身份核对及断线未知回执回归继续通过。

正式归档检查要求包含 `server/workspace-skills/reads.ts` 与能力包/通用调用器。没有界面改动，沿用已接受的桌面、手机及详情截图，不重跑 UI。

## 0.31.1 发布前检查

受管发布载体 `dingtalk-read-timeout-release-20261209` 从 `origin/main` 创建并快进到修复 `d9ca736`，没有带入其他 TEST 改动。`make check` 共1116项：1115通过、0失败、1项按条件跳过（未提供独立通讯服务测试二进制）；版本与类型检查通过。

`node paseo-plugin/scripts/verify-live.mjs` 使用独立 Paseo home、项目 registry 和真实临时 Git 仓库，实际插件加载、原网关连续性、重载更换自有 worker、卸载回收及100次连接回收检查通过，无失败或清理失败。此证据为真实宿主生命周期，75秒读边界仍为前述可控夹具证据。正常用户插件没有用于 QA。

正式候选归档确认包含能力包1.0.2、75秒读配置、通用取回调用器及新读取模块；`make release-check TAG=v0.31.1` 通过。本次没有新增截图，复用文案收尾已通过的 `wb-skills-ui-7rLpxX` 三张截图。

## 最终服务发布回执

服务所有者最终交付：正式后端 **0.2.363**、Web **0.2.360**，构建源 `25a5f66231a777b14f6598e816578f1946c782fd` 已进入其远端main，服务二进制SHA256为 `bb59537f7bca5897d53d6aa28a31cf6c2162b22531083a3561fd929e3d7b892d`。包含 aee46fb6、b1252931、666a508c，以及4abe0edc逐步准入、587ef14e启动修复和 `c088800db2b5dc422a8f6ca60d31714d5bfc7940` 只读外层60秒时限修复。该回执取代发布准备时的临时回退/待读取状态。

正式配置、数据样本与历史版本、来源、采集进度、报表、模型、网关及SSE由服务所有者审核保留，发布后模型运行complete。Workbench未操作该服务部署，下面真实平台结果直接复用服务所有者回执，未重复读取同一账号/URL；私有账号、链接、正文、原件及其内容摘要均留在Git外。

| 真实API | 最终回执与边界 |
| --- | --- |
| documents.inspect | resolved，实际资源为HTML文件 |
| documents.fetch / documents.elements | readable，并取得正文 |
| documents.access_info | access_info / not_submitted；未提交权限申请 |
| original | 取得50,173字节，与同轮fetch的SHA256一致；两次暂时失败后遵守退避补读，第三次成功，不表述为首次即成功 |
| GET dingtalk/access-requests?requestId=… | 不透明query编号的未找到分支：v2 HTTP200/code404，v1 HTTP404，均为document_access_request_missing |

上述GET仅证明未找到分支与编码/信封契约，不证明平台未提交，不授予重发权限。**有效回执找回、真实丢失通知恢复、未知提交不重发仍为契约夹具证明；真实权限申请和审批没有验证。** 全过程真实权限申请为0，submitted依然不等于批准。

## Workbench正式安装与真实连接核验

发布版本为 **0.31.1**，stable与`v0.31.1`发布提交为 `617bcce8feedaba2a71b0414306ce7eb239fb6ab`，修复提交为d9ca736。Release工作流48109565789成功，[公开Release](https://github.com/ZSA233/workspace-workbench/releases/tag/v0.31.1)附件SHA256校验通过；594个随包文件与本机实际Git stable安装逐一比对一致，内含能力包1.0.2和75秒读取模块。运行插件、Node后端、HTTP网关均报告0.31.1，插件running、后端未关闭；原网关端口和会话身份保留，工具目录仍为原有7项，无新增钉钉MCP。此次文档收尾独立进入main，插件/技能包源码及已发布制品不变。

通过**实际运行插件**的原连接检查确认配置修订3、凭据存在、connected=true、serviceVersion=0.2.363。设置中的来源目录接口沿用原v2/archive封装与鉴权，读取到1个启用的钉钉来源并有账号标识；未更改配置、来源或授权。此为Workbench连接和来源目录的真实证据，不是新增文档读取。本轮核验与文档收尾没有新增DWS文档调用、真实权限申请、正常插件重载或无关本地测试/UI重跑。

逐文件比较、实际连接和版本回执保留在Git外，最终汇总为`workbench-release-0311-closeout.json`；正文、原件与私有资源身份不纳入源码、夹具或文档。

## 剩余验收范围

- 本次检查的开发工作区installation=null，尚未安装/启用此技能；连接成功不等于真实会话可调用。用户需选定工作区和账号完成安装/配置，已有安装更新到1.0.2后需重新打开会话，不自动扩散授权。
- 真实Agent自动选技、原会话网关到平台读取、蓝湖真实采集任务的完整链路尚未新增实测。隔离真实宿主/HTTP网关与小型服务夹具、本机Codex repo发现、服务所有者的真实平台读取是分别记录的证据。
- 其他引擎、全部资源类型和真实申请/审批仍未完整验收；有效回执恢复及未知提交不重发维持夹具证明的准确范围。
