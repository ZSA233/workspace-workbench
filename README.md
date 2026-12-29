# Workspace Workbench

Workspace Workbench 用于查看和管理包含多个 Git 仓库的项目。它提供 Workspace
列表、提交历史、文件变化、文件预览，以及原生 Paseo 会话的资料投递与标题维护。

项目可以通过[只读测试观测适配器](docs/design/workspace-test-observation.md)提供执行记录和选测核对。
工作台在发现报告后显示「测试」页。项目也可显式开启或关闭入口。会话概览可查看最近运行，
点击进入当前工作区核对失败、变更测试和缺少执行证据的项目。Workbench 不替项目运行测试。

仓库也包含独立的 [Paseo Pocket Android App](android-app/README.md) 和
[网页资源工具](web-assets/README.md)。App 使用本地 Paseo 网页和系统 WebView，
与 Workbench 插件分别构建、维护版本；无需启用插件即可使用。

安卓安装包见 [Paseo Pocket Releases](https://github.com/ZSA233/workspace-workbench/releases?q=android-v&expanded=true)。
维护者可通过 [Android 发版流程](docs/releasing-android.md) 创建版本 tag，由 Actions 自动构建、签名和发布。

项目沟通、聊天档案和需求分析由独立 Git 仓库 `communications-service` 中的 Go 服务提供。
服务、独立 Web 后台和公共计算／索引组件在该仓库维护；本仓库保留 Paseo 界面扩展、客户端 SDK 和 HTTP 连接器。
Workbench 的“需求与反馈”扩展仅通过 API 连接，插件关闭或重载不会停止服务。

## 快速开始

正式运行需要 **Node.js 22.14+**、Git 和 Paseo。Workbench 自己的服务使用 Node.js，
不会安装或启动 Python 服务；项目本身仍可以声明 Go、Python 或 Node 运行时。

### 安装插件

```sh
paseo plugin install https://github.com/ZSA233/workspace-workbench.git \
  --path paseo-plugin \
  --ref stable \
  --id workspace-workbench-paseo \
  --json
```

在 Paseo 的“设置 → 插件”中启用插件。更新已安装插件：

```sh
paseo plugin update workspace-workbench-paseo --ref stable --json
```

开发版本可以把 `--ref stable` 换成 `--ref main`。插件显示已启用但没有运行时，执行：

```sh
paseo plugin reload workspace-workbench-paseo --json
```

### 初始化项目

在 Paseo 工作区的“＋”菜单中打开 Workbench。首次打开时，插件会扫描当前 Git 根目录及
嵌套仓库；如果当前目录本身不是 Git 仓库，也会向下查找仓库。默认扫描三层，发现的多个仓库
可以在同一个初始化向导中一起选择。确认范围后，Workbench 会保存项目配置并启动后端；
不需要编辑 JSON 或维护 `projects.json`。

没有 Git 仓库时，选择「以文件夹方式打开」即可浏览文件、查看会话、使用资源和工具与技能。
这会保存本地 Workbench 配置并登记项目，不会运行 `git init` 或改写已有 `.gitignore`。
以后在文件夹中加入 Git 仓库，可以打开「··· → 选择仓库」，重新扫描、勾选并保存范围。
保存后出现 Git 页；取消最后一个仓库会回到文件页。观察范围与创建 worktree 的仓库配置独立。

如果项目使用更上层的 `sourceRoot` 容纳分散的仓库，Workbench 根据项目配置所在的主目录、
受管工作区和明确启用的外部仓库识别当前目录。其他项目的主目录优先于外部仓库引用；
无归属或归属冲突时不自动绑定。

工作区入口依据当前目录打开对应项目；从全局入口打开时，由于没有当前工作区上下文，需要
手动选择已登记的项目。扫描受时间和目录数量限制，未完成时界面会提示。

默认配置和运行数据位于项目的 `.workspace-workbench/` 目录，其中包括项目配置、隔离
worktree、记录和缓存。运行数据默认由 Git 本地忽略。已有项目会继续使用原来的存储路径。

当前聊天输入框旁的单个 **Workbench** 胶囊可展开工作区概览：电脑显示锚定浮层，手机网页显示底部卡片；底部可打开完整工作台。默认展示真实仓库数与用途，可在 `···` 中调整字段。原生移动端继续使用已有入口，打开当前会话的 Workbench 后按需启用胶囊。

### 观察刷新时序

`limits.gitTimeoutSeconds` 控制单条 Git 命令。未配置
`limits.observationTimeoutSeconds` 时，观察总预算自动派生为 Git 超时加 5 秒；显式值低于
该下限会被拒绝。缓存 TTL 只触发后台刷新，不会清空最后成功内容。bridge 和前端等待会在
观察总预算上分别增加 2 秒和 1 秒余量，相关刷新周期与过期窗口由同一策略统一计算。

## Workspace 和仓库

- **新建 Workspace**：从自动发现的仓库中选择范围，系统创建隔离分支和 worktree。
  base ref 默认使用源码当前 `HEAD`，需要时可以在对话框中指定。
- **给已有 Workspace 添加仓库**：系统自动列出项目配置中尚未加入该 Workspace 的仓库，
  用户只需确认要加入哪些仓库和 base ref。创建 worktree、更新 manifest、运行时准备、
  失败恢复和重复请求都由 Workbench 自动完成，不需要用户手动执行 Git 命令。
- 添加仓库会改变 Workspace 范围，因此运行时准备中会暂时禁止添加。
  失败时保留逐库记录，使用相同选择重试不会重复创建已完成的 worktree。
- 删除会检查脏工作树、用户提交和身份变化；不满足安全条件时保留文件、分支和历史。

“自动发现”负责找到可用仓库，“添加到已有 Workspace”需要一次明确确认，这是为了避免
选定仓库范围被静默扩大。

Workspace 选择器默认按最近提交倒序显示，可切换为来源层级视图并记住选择。
层级缩进最多 24px；提交时间在后台核对，整轮完成后统一更新顺序。

“缓存与空间”Tab 提供全局和项目 Go 缓存、Workspace 目录占用及共享关系。
先读取统计快照，再异步更新过期数据；编译缓存和模块缓存分别预览、手动清理。
当前仅支持 Go，不包含按天或自动清理。缓存适配器扩展说明见
[插件说明](paseo-plugin/README.md#缓存与空间)。

## 运行时和 Agent

如果项目配置了 `toolchain`，在 Workbench 的“项目运行时设置”中准备所需版本和缓存。
这些运行时属于业务仓库；Python 只在项目明确要求 Python 时使用。

## 进一步阅读

- [工作流退役说明](docs/design/retired-workflows.md)
- [Node 后端职责和兼容性](paseo-plugin/backend/README.md)
- [发布和固定版本安装](docs/releasing.md)
- [安卓端卡顿排查与日志采集](docs/android-client-pressure.md)

开发者可以运行 `make check` 检查插件类型和测试，运行 `make package` 构建发布形态的
插件压缩包。

Workbench 的会话关联工作区、短摘要和逐会话标题维护见 [使用说明](paseo-plugin/ORGANIZER.md)。
