# HTML 页面预览调研

调研日期：2026-12-03。以下保留实施前的现状与可行性记录；页面预览现已完成，交付范围见 [v0.23.0](../releases/v0.23.0.md)。

结论：Paseo 官方支持自包含 HTML 的页面预览，但不提供普通网站那样的关联文件和网络资源加载。Workbench 当前提供 HTML 源码查看，尚无 HTML 页面渲染。插件可以补上页面预览，并通过新版宿主的正式文件面板接口提供直接入口。

## 官方预览为什么可能只剩一个壳

本机安装的 Paseo CLI/server 为 0.18.2。其附带 WebUI 的 `FileHtmlPreview` 将 HTML 放入 `data:text/html` URL，用 `sandbox="allow-scripts"` iframe 打开，并在源文件前强制插入 CSP。安装包与调研时上游源码的关键策略一致：

| 内容 | 官方预览行为 |
| --- | --- |
| HTML 本身、内联 `<style>`、`style` 属性 | 可以显示 |
| 内联 JavaScript | 可以执行，受 iframe 隔离 |
| `<link href="./styles.css">`、旁边的 JS、图片、字体文件 | 没有原文件目录可供加载；对应网络资源也不在 CSP 允许范围 |
| CDN CSS、JavaScript、图片和字体 | 被 CSP 拦截 |
| `fetch`、XHR、WebSocket | 被 CSP 拦截 |
| 部分已内嵌的 data/blob 资源 | 依资源类型允许；不等于能加载任意 URL |

这能解释依赖 CDN Tailwind、React 等运行时的页面丢失样式或变成空壳。内联 CSS 不是普遍禁用的：若完整样式已经放在 `<style>` 里仍然失效，就需要继续检查具体文件的脚本错误、原有 CSP 或编码等。

官方明确把预览定位为自包含文档，保护宿主 DOM、存储和其他文件。给文件再添一条宽松 CSP，不能放宽宿主已强制加入的策略。简单改成 blob URL 或直接使用通用 `DocumentFrame`，也不会自动获得原文件的目录和资源。

来源：[官方安全说明](https://github.com/getpaseo/paseo/security#html-file-preview)、[HTML 预览 CSP](https://github.com/getpaseo/paseo/blob/main/packages/app/src/file-panels/html-preview-csp.ts)、[Web HTML 查看器](https://github.com/getpaseo/paseo/blob/main/packages/app/src/file-panels/html-preview.web.tsx)。

## Workbench 当前实现

- [document-panel.tsx](../../paseo-plugin/client/document-panel.tsx)：Markdown 和图片／视频有预览分支；HTML 没有页面分支，默认进入源码。预览／源码切换目前仅对 Markdown 和 SVG 提供。
- [code-syntax.ts](../../paseo-plugin/shared/code-syntax.ts)：`.html`、`.htm` 已识别为 `markup`，可以做源码高亮。
- [documents.ts](../../paseo-plugin/server/backend/documents.ts)：普通 HTML 按文本读取；UTF-16 BOM 被识别，不会仅因为含零字节就当二进制。UTF-8 分支的前 4096 字节含 NUL 等情况才会触发相应二进制判定。
- [files-manager.tsx](../../paseo-plugin/client/files-manager.tsx)：文件树已有打开操作；顶部 `files-native-selection` 条只显示会话所选文件的名称、路径及取消按钮，确实没有直接打开按钮。
- [files-workspace-panel.tsx](../../paseo-plugin/client/files-workspace-panel.tsx)：会话文件可匹配到 Workbench Workspace 并在树中定位。不能匹配的文件也可能仍显示选择条；不能假设所有会话文件都属于当前 Workbench 文件根。
- [native-file.ts](../../paseo-plugin/shared/native-file.ts)：原生会话文件 RPC 目前只有下载和分块读取协议，没有页面及其依赖资源协议。

HTML 通常是文本文件，不是需要通用二进制渲染器才能打开。图片、视频已有专用预览；PDF、Office、归档等需要各自的格式支持，不能因新增 HTML 就一起获得页面预览能力。

## 插件能否直接接管官方文件入口

可以。官方现提供 `client.addFilePanel`，按扩展名注册文件查看器；用户可以通过首次选择、`Open with…` 和文件关联设置选择插件。它比观察宿主私有状态后再在侧边栏提示更适合用作 HTML 页面入口。

官方文档标注文件面板从 Paseo 0.13.0 起提供，本机安装的 0.18.2 插件契约中也确实存在该接口。但仓库当前依赖的 `@getpaseo/plugin` 是 0.10.2，声明的最低宿主为 0.8.0，尚未注册文件面板。实现时需要处理 SDK 和旧宿主兼容：较新宿主使用正式入口，旧宿主仍可从 Workbench 文件树进入，或在明确变更最低版本后统一迁移。

`DocumentFrame` 是通用文件容器，其 HTML 沙箱不开放脚本，也没有关联文件服务；它不能直接替代所需的完整 HTML 查看器。

来源：[官方文件面板文档](https://github.com/getpaseo/paseo/blob/main/public-docs/plugins/reference.md#file-panels)。

## 建议的实现范围

先补“HTML 文件＋本地关联资源”的页面预览，复用同一套渲染和资源逻辑，供 Workbench 文件页和官方文件面板两个入口使用。

用户从文件树打开 HTML 时默认看到页面，并可切回源码；会话文件选择条增加“打开页面”。支持新版宿主时，原来的 HTML 文件页也能选择 Workbench 查看器，减少来回定位。

资源处理必须是完整的一层能力：按 HTML 所在目录解析 CSS、图片和字体，递归处理 CSS 的 `@import`、`url()`，正确处理编码及相对路径；以受控内嵌资源生成预览快照，保留文件版本和 Workspace 实例校验。只把 HTML 字符串塞进 iframe 仍会遇到当前问题。

先让静态布局、图片、字体和自包含交互可靠显示。iframe 保留独立源隔离，不向页面暴露宿主 token、RPC 或文件系统桥接。关联资源只能通过宿主确认的文件根读取，沿用越界和符号链接保护；不能把页面任意指定的路径当作读取授权。会话文件不属于现有 Workbench 根时，需要独立核验其宿主 Workspace 范围。

| 页面类型 | 评估 |
| --- | --- |
| 单文件报告、设计稿、自包含 HTML | 增加渲染分支即可覆盖，成本较小 |
| HTML＋本地 CSS／图片／字体 | 推荐首期目标；依赖解析、资源封装和版本一致性是主要工作，整体中等规模 |
| 依赖 CDN 的设计稿或图表 | 还需受控获取／打包指定依赖，或独立的联网预览能力；本地资源预览不能自动解决 |
| Vite／React 等项目源码、ES 模块图、API、登录、热更新 | 应走项目运行预览，通常需要构建或开发服务器；打开 `index.html` 不等于启动应用 |

若后续提供真实站点预览，应使用与宿主隔离的服务来源，并解决远程主机、Relay、HTTPS 和手机访问，不能把宿主的 `127.0.0.1` 地址直接当作所有客户端都能打开的 URL。

## 本轮验证及限度

运行了临时调研脚本，提取**本机安装包的实际 `withPreviewCsp` 函数**，在独立 Chromium 中使用相同 data URL 和 iframe sandbox 复现；另用真实临时 Git 仓库调用当前 Workbench `files.request` 文档读取逻辑。7 项检查通过：

1. 同一 HTML 作为正常 HTTP 页面，旁边的 CSS、JS 能加载。
2. 使用安装包预览策略后，内联 CSS、JS 保留，相对文件资源不能加载。
3. 改成绝对资源地址仍被 CSP 拦截；`fetch` 也被拦截。
4. 把同一 CSS、JS 内嵌回 HTML 后，样式和行为恢复。
5. UTF-8 `page.html`：`binary=false`，可读取源码。
6. 带 BOM 的 UTF-16 HTML：`binary=false`，可读取源码。
7. 含 NUL 的对照文件：`binary=true`。

临时产物：[复现脚本](/tmp/wb-html-preview-research/research.mjs)、[JSON 报告](/tmp/wb-html-preview-research/report.json)、[关联资源缺失截图](/tmp/wb-html-preview-research/official-policy-relative-resources.png)、[内嵌资源恢复截图](/tmp/wb-html-preview-research/official-policy-self-contained.png)。这些是本机临时文件，不是随仓库交付的验收资产。

这是安装包实际策略的浏览器复现和真实后端读取证据，不是完整 Paseo 宿主端到端验收。未重载日常插件、未向日常注册表加入测试项目。未修改生产代码，也未运行功能发布的完整回归。

用户未提供具体 HTML 路径，本轮没有诊断某一个原文件，也未核对用户当前浏览器实际加载的 WebUI 是否与本机安装包完全相同。已确认的官方限制足以解释所述现象；具体文件是否另有问题仍需按其资源引用和控制台错误核对。
