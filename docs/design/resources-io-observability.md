# Resources and I/O activity

Implementation of the approved five-state resources design. The primary label is
资源 (saved `cache` navigation keys remain compatible); its subviews are 空间, I/O 活动
and [用量](subscription-usage/README.md). The space view has an open summary band, scope rows and the three
largest Workspace directories. Paths, full lists and destructive actions belong
in user-opened inspectors. Cleanup still uses the existing preview, durable request
identity and uncertain-receipt protocol. Workspace directories are never cleanup
resources. Cache and Workspace totals remain separate because they can overlap.

## UI inventory

Use the host theme's background, surface, foreground, muted and border colors,
with Workbench's semantic blue accent (including light mode). Content is 14 px, secondary 12 px, section headings
16 px semibold, metric values 30 px; spacing 8/12/16/24/32 px; radii 6–8 px;
hairline dividers and 18 px outline icons. Avoid extra metric cards, status banners,
paths on the overview and explanatory paragraphs. Mobile uses one column and
44 px minimum targets. Inspectors are a right pane on desktop and bottom sheet on
mobile. Settings and operation details follow the same component family.

Allowed main copy: 空间, I/O 活动, 当前项目, 本机, 缓存占用, Workspace 目录,
项目共享缓存, 全局共享缓存, Workspace 专属缓存, 占用最多的 Workspace,
查看全部, 实际执行, 分钟峰值, 失败, 记录设置, 清理预览, 确认清理.
Numbers, time labels, operations and scope names always come from actual records.
Empty/unmeasured/unrecorded states remain explicit rather than simulated data.

## Recording contract

Count Workbench-owned filesystem API calls, child process executions, HTTP requests
and connection attempts at their execution boundaries. These are application I/O
counts, not physical disk IOPS, system CPU or operations performed inside a child
process or the native host. Count a shared producer once; cache reuse and joined
consumers are separate events. Queue priority does not identify the user trigger.
Root contexts carry a bounded source, trigger, project and Workspace identity;
commands use sanitized signatures, never raw argv, URLs, credentials or content.

Persist bounded minute aggregates and bounded representative/root details in a
host-local SQLite database shared by plugin and backend processes. Default: on,
7 days, 16 MiB. Detailed capture is opt-in for at most 10 minutes. Buffer writes
and flush only when work has occurred; no idle writer timer, background scans or
polling. The writer bypasses instrumented adapters. Its transactions and dropped
records are reported separately. Failed/busy/full recording never fails business
I/O. Coverage intervals distinguish recorded zeros from stopped/disabled gaps.

The activity view only queries these records on open, focus, selection or manual
refresh. It must not itself demand Git, Workspace activity or cache measurement.
Space measurement remains an existing finite demand task. Monitor/settings/export
reads are suppressed from activity recording to avoid self-amplification.

## Low-cost counters (2026-12-09)

Ordinary file adapters reuse per-context/operation counters and update bounded
minute groups and task summaries in place. They do not create/serialize a full
event on every call, generate a per-call UUID, or reenter AsyncLocalStorage to
record the call. Existing duration, failure, byte and attribution semantics stay
accurate; only the explicit, time-limited detailed mode takes the event path.
Git/process/network attribution remains available for diagnosing expensive work.

Pending work schedules one five-second flush; snapshots/settings/close can flush
on demand. No work means no writer timer. Settings are reread at most every five
seconds during real work (including between processes), not by background polling.
Retention work runs at most once per active minute unless the batch cardinality
requires earlier pruning. Memory and database capacity limits stay enforced.
No database schema replacement or historical data erasure is needed.

The opt-in `scripts/benchmark-io-recording.mjs` uses only an owned temporary cached
file. Seven rounds of 10,000 calls measured median native 14.19 ms, aggregate
16.49 ms, and event-path 25.28 ms on this Mac Studio. The added wall time fell
from 11.09 ms to 2.30 ms (about 79%); this is a microbenchmark, not a CPU-utilization
claim for the host or a disk throughput measurement. It is not added to release CI.

The I/O view derives per-kind minute series from already-read aggregates. Category
selection and inspection are local; no Git requests or scanning are added. Peak,
active minute-bin count and longest consecutive run distinguish bursts from
sustained activity. Unknown/evicted intervals remain gaps and break a run; there
is no invented universal high/low threshold. Source summaries remain inspectable
without enabling detailed capture. The displayed transaction preparation time is
explicitly separate from full CPU overhead and commit latency.

Validation: typecheck and full Node suite passed (1120 tests, 1119 passed, one
environment skip). Targeted tests exercise real adapters, rollover/flush accuracy,
summary attribution, expiry/disable, failure recovery, idle writes and gaps.
Rendered QA uses the actual plugin in an isolated Paseo home and registry; the
Browser plugin is unavailable in this session, so local Playwright is used.
Actual-host desktop (1568×1003) and mobile (430×1000) checks passed, including
category/source inspection, persisted detail-mode on/off, clipboard export and
isolated cache cleanup. Monitor focus/manual refresh caused zero Git or directory
work; no page/console errors or horizontal overflow. Evidence:
`/tmp/wb-resources-proof-DV2Fqs/report.json` and its eleven screenshots.


## 验收记录（2026-12-08，Mac Studio）

基线：`origin/main` / `5c35f4b6b40b1587f5039d3470d769ee634d73b9`（0.29.1）。
Workspace：`resources-io-observability`；分支：
`obs/resources-io-observability/workspace-workbench`。
未将旧 Mac mini patch、bundle 或设计图纳入生产提交。

- 类型检查通过。全量 Node 回归 1090 项：1089 通过、1 项跳过；之后针对归因、导出及最后的 UI 调整继续运行受影响测试。
- 实际插件由 `verify-live.mjs` 加载，使用独立 Paseo home、项目注册表、仓库和 Go 缓存。
  这与单元测试中的 mock 会话证据分开；日常插件没有为验收而重载。
- I/O 页面停留、返回前台和手动刷新：Git 执行增量 0、记录增量 0。
  首次健康探针的延迟批量入库在取基准前等待完成，避免把验收探针误判为页面扫描。
- 设置通过真实 RPC 保存后可重新读取；Workspace 全量列表搜索与 Escape 关闭通过。
- 清理预览、桌面／手机确认按钮、实际 `go clean -cache` 与持久化 `complete` 回执通过。
  所有目标均在本次临时项目内；普通 Workspace 目录不提供缓存清理入口。
- 100,000 次 API 事件聚合为一次事务、单个分钟桶；本机定向测试约 90 ms。
  这是记录器的合成压力测试，不是全机 CPU 或真实文件扫描吞吐结论。
- 空闲无写入定时器／文件变化、停录、10 分钟详细采样上限、重启缺口、容量裁剪、
  记录失败不影响业务、未知数据库保护及跨仓库归因均有独立回归。
- 记录是应用 API 计数。SQLite 主文件受页数硬上限约束；短暂的 SQLite 回滚日志不计入 UI 的主文件占用。
  未覆盖宿主／子进程内部磁盘操作，也不将 SDK 内部报文推测成网络次数。

### 原型对照

接受稿：根 checkout 的 `.local/designs/resources-io-20261208-v1/01…05`。
以 `view_image` 对照接受稿和真实截图；桌面 1568×1003、手机 430×1000。
先尝试 Paseo Browser：可连接的 Windows WebView 带入日常客户端连接状态，
无法满足独立验收隔离，因此改用本机 Playwright 的新浏览器上下文。

| 检查点 | 结果／修正 |
| --- | --- |
| 信息结构与文案 | 资源下仅空间／I/O 活动；首页未加入路径长清单、解释横幅或错误弹窗 |
| 概览与密度 | 两项独立占用、缓存范围、最多三个 Workspace；完整列表主动打开 |
| 字号与间距 | 14 px 正文、12 px 次要字、30 px 指标；开放分区及细分隔线 |
| 配色与图标 | 宿主中性色、蓝色重点、线性图标；修正原生 Switch 未采用预期颜色的问题 |
| 选择与详情 | 选中范围有轻量底色；桌面侧栏、手机底部卡片，保留主体上下文 |
| 移动操作 | 单列无横向溢出、44 px 操作目标；修正长详情挤出底部确认按钮的问题 |
| 设置与键盘 | 修正下拉菜单被后续行挡住、输入框内 Escape 未关闭详情的问题 |
| 数据与缺口 | 所有示例值改为真实记录；未知／未覆盖不补零，失效用刷新图标颜色表示 |

首屏文案对照无未授权说明性文案。产品差异：沿用现有宿主壳层的尺寸与主题；
仅展示实际存在的资源范围及 Workspace，示例的第三条 Workspace 和网络行不会补造。
原型图号与“示例数据”标识不进入产品。上述资源正文、层级、交互和响应式结构已逐项对照验收。

可重复执行：`npm --prefix paseo-plugin run test:resources-ui`。
最终实际宿主记录与 11 张截图：`/tmp/wb-resources-proof-WaTd83/`。
`report.json` 中 `ok=true`、`hostExit=0`，清理回执为 `complete`，无页面异常或 console 错误。
原型和实际截图均已通过 `view_image` 对照；临时草稿与失败截图不作为验收证据。
