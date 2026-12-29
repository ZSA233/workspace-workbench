# v0.62.0 文件夹与跨目录项目验收

2026-12-30。基于 `origin/main` 创建独立工作区，保留并接入随后发布的 v0.61.0。功能提交 `4ebe645`，版本提交 `d205547`。

## 复现与判断

一个项目显式引用其他目录中的仓库，因而将 `sourceRoot` 设为多个项目的共同上级。原面板与会话注入逻辑都按该路径前缀认领目录。检查发现宿主会话的 cwd 正确，但插件将未登记的同级文件夹归给了这个项目。空目录没有 Git 时，初始化又会因必须至少选择一个仓库而被阻塞。

## 隔离验证

- 本地 `make check` 通过类型检查和 1,422 项测试，零跳过。包含独立编译的 Communications 服务、本地模拟消息来源和真实媒体解码用例。版本元数据与插件打包检查通过。
- `WORKBENCH_LIVE_MCP_IDENTITY=1 node paseo-plugin/scripts/verify-live.mjs` 使用临时 home 和登记表，在真实 Paseo 上加载插件，模型使用本地协议夹具。验证了同级目录隔离、被引用仓库的独立项目优先、原会话恢复和重复升级后只保留一个 MCP 入口。
- `node paseo-plugin/scripts/verify-workspace-routing-ui.mjs` 使用隔离 Paseo 和 Chromium。全局入口保持手动选择。无 Git 的父目录可勾选两个子仓库，切换项目不串数据。纯文件夹能查看文件列表并切换会话、工具页，不写入 Git 元数据或改写已有忽略文件。后加子仓库时，重新扫描并保存后显示 Git，取消最后一项后回到文件页。
- 另以无 Git 可执行程序的环境启动文件夹项目，验证后端、空仓库清单和重复保存保护。旧绑定拒绝创建工作区、追加仓库和读取其他项目操作状态，相关历史记录保留。

## 发布和本机回读

[正式发布流程](https://github.com/ZSA233/workspace-workbench/actions/runs/52564483881)验证成功，[v0.62.0](https://github.com/ZSA233/workspace-workbench/releases/tag/v0.62.0) 与 stable 对应提交 `d205547730bdf4454ee08ead4cbf8b9143beba8e`。发布归档与 SHA256SUMS、GitHub 摘要匹配，归档 SHA-256 为 `6566f62545af7bb16d9ec5eb8f4170886d57acd45d18cc03bed8f9b30d77ef1b`。抽检归档中的版本文件、项目识别、初始化页面及会话身份代码与提交一致。

本机正常安装器两次 HTTPS 检出达到 120 秒时限。将同一仓库在安装暂存目录下的传输临时改为 SSH 后，通过正常 stable 更新流程安装。已移除临时规则并验证原 Git 配置摘要恢复。插件来源保持原 GitHub 地址，状态为 running，插件和两个受检项目的 Workbench 后端均为 0.62.0。

通过真实宿主的项目查询回读，原先误识别的文件夹及两个下级目录均无匹配，另三个已登记项目的归属正确。原会话在错误项目上的身份由 ready 变为 mismatched，当前 Workbench 会话身份仍有效。原文件夹扫描完整，仓库数量为零，未创建配置或 Git 仓库。界面操作在隔离浏览器中完成，未操作用户正在运行的会话。
