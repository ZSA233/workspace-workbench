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

## 外部服务状态

communications-service 的 aee46fb6、b1252931、666a508c 已由其所有者合入 main，并独立部署过；本次不操作服务部署、不发送真实权限申请。服务所有者正在修复并发布组合读取的有界等待与启动顺序，当前提供的健康回退版本为后端/Web0.2.360，下一后端拟为0.2.361、Web保持0.2.360。组合读取的最终真实验收仍待其回执；本页的虚拟时间与契约夹具不是现网读取成功证明。
