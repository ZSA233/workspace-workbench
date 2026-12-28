# Paseo 网页资源

## 独立服务器网页发布

`Managed web release` Actions 每 15 分钟检查官方稳定版本（每小时第 7、22、37、52 分钟）；
发布流程或构建模板更新后也会自动检查，另支持手动指定版本。
GitHub 定时任务可能延迟或漏触发，此频率不是准点保证；需要立即检查时可运行
`Run workflow`，留空版本跟随最新稳定版，也可填写指定的官方版本。
每轮只在发现尚未发布的版本时启动构建，完整的已有版本直接跳过。
运行摘要会显示本轮发现的官方版本、目标发布标签，以及是否需要构建。
检查和发布使用公开仓库的标准 Ubuntu runner，计算用量免费；
规则见 [GitHub Actions 计费说明](https://docs.github.com/en/billing/concepts/product-billing/github-actions)。
构建模板位于 `recipes/`，固定上游提交后接入网页启动和文件传输适配，验证并生成标准网页包。
Paseo 模板保留同源 Access HTTP 下载交接，不读取正常 Paseo home。
稳定版不设大小版本白名单。新版本自动尝试构建，只有源码适配、文件传输测试和页面加载检查
全部通过后才发布。预发布版本不自动跟随。

### wb.13 从系统文件选择器返回后上传

在 Paseo 网页的消息输入框点「＋」选普通文件时，系统选择器可能跨过一次断线或主机连接更换。
网页沿用上游读取、大小校验、待上传列表和回执处理。每份文件发送前，从原主机的运行时取得
当前连接，核对主机身份，并用 SDK 的只读 ping 确认可用。等待连接最多 15 秒，期间切换
会话、主机拒绝连接或身份不符都会终止等待。文件请求发出后不自动重发，避免回执丢失时重复上传。
图片仍沿用本地暂存流程。网页包和 Pocket 的更新分别管理。

复测步骤和结果见[文件选择器断线验收](../docs/verification/pocket-file-upload-20261228.md)。

### wb.12 离线启动的等待与取消

离线重试只为当前等待保留取消回调。手动连接会中断正在等待的同源诊断，
新一轮启动接管界面后，旧的重试循环退出时保留当前状态。连接探测仍归宿主管理，
沿用 10 秒探测超时和上限 15 秒的退避间隔。此配方用于后续独立网页构建，
Pocket 内置网页版本由自己的锁文件决定。

### wb.11 网页连接与上游桌面凭据变更

网页应直接连接提供页面的主机，在旧版 WebView 上也能发起 WebSocket 握手。Paseo
0.22.0 已从客户端和连接探测中移除桌面凭据回调，网页沿用官方网络认证，不再修改或
生成桌面凭据文件。重建 0.21.6 等仍有完整旧调用链的源码时，保留 wb.10 的浏览器保护。
同源启动重试、手动连接和 Access 下载交接继续独立生效。

启动预检发现凭据文件缺失但调用仍在、必要源码缺失、插入点不唯一等结构问题时，
报告适配脚本和源码位置，返回 78 并复用下方的失败缓存。普通读写、网络或编译错误
仍可重试。打包验收在同版本的隔离宿主上分别以全新浏览器上下文测试正常启动和
模拟旧版 WebView 的首次握手中断恢复。两次都必须登记当前主机，不能尝试备用端口。

### wb.10 旧版 WebView 启动兼容

普通网页缺少桌面宿主时跳过桌面凭据查询，避免 Chromium 114 在建立 WebSocket 前把
自定义 TCP 地址解析为路径。保留原有网页登录、主机密码和桌面端校验。打包验收模拟旧内核
的 TCP 路径行为并中断第一次握手。连续失败后页面提供重新打开、手动连接及固定错误提示，
只检查同源服务状态，不上报诊断数据。

### wb.9 同源启动恢复

网页沿用官方动态提供的连接提示。仅当提示与页面协议、域名和有效端口一致时，首次连接使用
10 秒探测，失败后按 1、2、4、8、15 秒间隔串行重试，最长间隔 15 秒。启动页显示重连状态。
已有登记交给官方连接管理器，明确的协议拒绝停止重试。无提示及其他来源保留官方流程。
配方不保存部署地址、设备身份或凭据。发布验收中断首次 WebSocket 握手，要求同一页面
自动登记隔离宿主并检查没有尝试备用端口。

### wb.8 下载交接

构建只修改官方 `stores/download-store.ts`，另附平台适配模块和回归测试。脚本在凭证已校验、
文件名已解析、传输尚未选择的位置插入一次调用。交接后返回 `delegated` 并关闭当前下载提示，
最终保存结果由系统显示。图标、提示组件、下载状态类型和翻译沿用上游。无 Access 能力时
继续官方传输（含官方会话 64 MiB 限制），原生 Paseo 保留原保存入口。发起交接后失败
只报告错误，不再次使用一次性凭证。

- 能力与创建入口保持同源 v1。只有服务明确返回 `download_handoff_versions` 包含 2，
  且受支持的 Android Pocket 同时声明独立的 `AccessPocket-Downloads/2` 标记，才附加
  `handoff_version: 2`。标记仅用于协议选择。v2 只接受固定的
  `/__access/downloads/v2/{64 位十六进制票据}/start`。其余组合继续 v1，浏览器和
  Windows 使用原 `content` 链接。主机身份复核、领取和释放由服务端负责。
- 源码预检和补丁在同一遍完成，先于上游 npm 安装。缺失或歧义的结构返回 78，首次失败
  仍上传日志、标记作业失败并保留旧版本。定时任务命中相同上游提交与配方内容的失败缓存时
  只查询状态。手动运行、重跑和代码推送绕过该缓存。缓存过期后允许再次检查。
  网络、磁盘、编译和测试错误正常重试。修正已发布配方须另升配方版本。
- 本地检查：Node 22.16+、Python 3.12，执行 `npm --prefix web-assets test` 和
  `python3.12 -m unittest discover -s web-assets/test -p 'test_*.py'`。上游下载测试、
  类型检查和打包通过下方构建命令执行。独立宿主验收使用 `WEB_RELEASE_ROOT` 指定
  含 lock.json、output/ 的目录，提供同版 `PASEO_CLI` 与 `PLAYWRIGHT_MODULE_PATH`
  后运行 `node web-assets/src/verify-host.mjs`。

### 历史版本

自 `wb.6` 起，网页发布只检查本次网页产物：构建和应用类型检查、下载适配回归、
压缩包在对应版本的隔离 Paseo 中实际加载，以及发布清单与附件校验。
页面检查直接加载打包后的资源，不依赖“添加项目”等上游界面的文案和操作流程。
Workbench 插件的完整测试、视频工具和插件生命周期检查由插件自己的 CI 负责，
不再阻挡独立网页发布。未修改的官方 SDK 和宿主运行时也不重复运行整套回归。

`wb.7` 同时识别原有的 Lucide 命名导入和新版的单图标默认导入，保留上游按图标
拆分的结构。未知或不唯一的图标来源仍在写入前停止适配；下载凭证校验和原生下载
回退不变。构建输出保存在 `web-verification` 附件的 `build.log`，构建失败也上传，
可直接查看失败文件和结构诊断，不必依赖 GitHub 登录后才能读取的作业日志。

`wb.4` 移除旧重连补丁，直接使用官方 SDK 和网页运行时。官方
[#9558](https://github.com/getpaseo/paseo/pull/9558) 已随 0.16.0 发布，
修复初始化时丢失关闭事件、入口首次连接后子主机等待轮询，以及入口恢复后
子主机等待重试的问题；同时覆盖有慢速备用连接的恢复场景。
网页仅保留 Workbench/Access 下载交接适配。

自 `wb.5` 起，构建按 TypeScript 代码结构找到已校验的下载凭证和后续的传输选择，
在两者之间接入 Access。调整相邻导入、注释、行号或翻译顺序时，同一构建模板仍可用。
关键结构缺失或不唯一时，构建报告对应文件和匹配失败的位置。发布前同时运行官方下载
测试和 Access 交接测试，覆盖普通浏览器回退、原生 Paseo 下载以及交接失败。

自 `wb.3` 起，验证后端随本次解析的官方版本安装，兼容性清单中的
`${upstream_version}` 也展开为该确切版本，避免新版网页仍宣称或验证旧后端。

历史 `0.15.4-wb.2` 包保留当时的重连修复；新构建不再叠加这项旧补丁。

发布标签为 `paseo-web-v<上游版本>-wb.<配方版本>`；包含压缩包、
`frontend-release.json` 和 `SHA256SUMS`。清单记录源码、配方、兼容后端及逐文件散列。
发布不移动插件 `stable`、不改变默认 Latest，也不更新 Pocket APK 或其内置网页锁。
已存在的完整版本直接跳过。构建或兼容性回归失败时不发布。

```sh
npm --prefix web-assets ci --ignore-scripts
node web-assets/src/release.mjs resolve --recipe paseo --output .local/web-release/lock.json
python3 web-assets/src/build-release.py --lock .local/web-release/lock.json \
  --work .local/web-release/source --output .local/web-release/output
```

新增模板只在发布方维护来源、配方和兼容性验证。消费方通过通用 GitHub Release
来源配置选择 `paseo-web-` 标签及 `paseo-web-*.tar.gz`，不需要执行源码构建命令。

## 原有 Pocket 内置资源

```sh
npm --prefix web-assets ci --ignore-scripts
npm --prefix web-assets test
npm --prefix web-assets run bundle
```

锁定 `@getpaseo/server@0.13.0` 的 npm 签名与 SHA-512。只读取归档，不执行上游脚本。
生成的网页位于 `android-app/app/src/main/assets/paseo/`，不提交生成文件。
公钥在 `trust.json` 固定；更换公钥必须经过代码审查和 APK 升级。
包签名遵循 npm 的 `name@version:integrity` 格式，下载地址可以换成镜像。
构建缓存和网页安装目录不是 Cookie / IndexedDB 配对数据。

生成可静态托管的镜像（归档内容不变）：

```sh
node web-assets/src/mirror.mjs --version 0.13.0 --output web-assets/output/mirror \
  --public-base https://mirror.example/paseo/
```

将生成目录部署到该 HTTPS 地址，然后在 App 自定义来源中填写
`https://mirror.example/paseo/latest.json`。此命令不修改 relay 配置或发布线上资源。
