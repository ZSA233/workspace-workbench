# 明确选择的文件导出与写保护分离

基线：origin/main 1f91de149cc28dd49a53245ca3e93b66dd1b879a（0.31.3）。

问题有两层：会话文件选择条清空树选区，而发送按钮只读取树选区；文件树、
预览页和下载／发送后端又把 readOnly/protected 当作导出禁令。因而只修按钮无法
解决右键或位于 .workspace-workbench/worktrees 下的文档读取。

## 读取与修改

明确选择的文件下载和发送使用现有文档只读查看范围。显式下载只读目录允许读取
该目录内容；普通仓库 ZIP 继续跳过隐式到达的内部元数据。传输暂存仍不可枚举或
导出，符号链接不扩大文件读取范围。Workspace 实例、文件版本、摘要、分块大小及
下载选择固定规则保持；上传、移动、删除和复制的保护不变。

会话原生文件在按钮点击时只读取一次 stat，不发下载 token。发送引用区分原有的
Workspace 实例与新增的原生宿主／会话引用。原生分块每次通过宿主确认工作区目录，
校验宿主、路径和修订；传给同一个 ArchiveOutbound 流程，浏览器不搬运发送字节。
准备和首次提交前核验原文件，保留连接隔离、确认预览与幂等提交。旧引用及历史兼容。
这里只增加按需读取，没有定时器、扫描或全会话注册。

## 验证

类型检查、版本一致性及完整 Node 回归通过：1131 项，1130 通过、1 项环境跳过。
定向 47 项涵盖只读单文件／多选／目录 ZIP、分批选择、真实字节、版本变化、路径
越界、符号链接、私有暂存、写保护与旧发送引用。

实际界面使用隔离 Paseo home、注册表、临时项目、真实 Go HTTP 服务和合成 DWS。
Browser 插件不可用，使用现有 Playwright；不向真实钉钉联系人发送测试资料。

新流程实际通过：右键只读文档 → 下载原字节；右键 → 钉钉收件人 → 预览 →
明确发送 → 平台接收；预览页 → 下载原字节；宿主真实文件选择 → Workbench
选择条 → 原生下载／同一发送流程。桌面 1440×1000、手机宽度 430×1000 无页面
异常或错误层。宿主有 useNativeDriver 的 Web 动画降级提示，与文件流程无关。
证据：/tmp/wb-outbound-proof-CJhJxv/。

```sh
WORKBENCH_NATIVE_EXPORT_ONLY=1 COMMUNICATIONS_SERVICE_DIR=/path/to/communications-service \
  node --experimental-strip-types paseo-plugin/scripts/verify-outbound-ui.mjs
```
