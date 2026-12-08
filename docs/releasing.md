# Workspace Workbench 发布说明

Workspace Workbench 使用 `MAJOR.MINOR.PATCH` 版本号。根目录的 `VERSION` 是唯一版本
来源，Paseo 包和锁文件都必须与它一致。

## 升级并检查版本

按照公开兼容性影响选择最小升级范围：

```sh
make bump-patch   # bug 修复，不改变预期的公开 API
make bump-minor   # 向后兼容的新功能
make bump-major   # 不兼容的公开契约变化
make check
make release-check TAG=v0.1.1
```

升级命令只修改版本元数据，不会创建 commit、tag、Release 或远端变更。提交前请
检查 diff，并补充发布说明。

## 发布版本

```sh
git add VERSION paseo-plugin/package.json paseo-plugin/package-lock.json
git commit -m "chore(release): v0.1.1"
git tag -a v0.1.1 -m "Release v0.1.1"
git push origin main v0.1.1
```

Release workflow 会检出指定 tag，运行 Node 插件的完整测试和构建流程，发布带有
`SHA256SUMS` 的 Paseo 插件附件，然后将通过验证的同一个 commit 推进到
`stable` 分支。它不会发布到 PyPI 或 npm。发布任务使用并发锁，且只允许
`stable` fast-forward 到新版本；如果 stable 已经分叉，workflow 会在创建 Release
之前停止，不会强制覆盖远端提交。

手动触发 workflow 时必须指定已经存在的 tag，并通过同样的版本检查。手动重建默认
不会移动 stable；只有明确需要把该 tag 推进到 stable 时才设置布尔输入
`promote_stable=true`。这样重建旧版本不会意外把 stable 回退。

同一提交已有与 VERSION 对应的精确 tag 时，分支 CI 跳过重复的完整验证，由发布任务
验证一次；PR 和新的未标记提交仍执行完整验证。验证任务限时 12 分钟。视频集成测试
需要 ffmpeg／ffprobe；仅在缺少时安装必需软件包，安装限时 90 秒，不执行全量软件源
更新。真实宿主验证继续在本机隔离环境执行。

旧 CI／发布任务卡住且本地没有 Actions API 凭据时，可在明确授权的 main 提交信息中
写入 `[cancel-actions:任务ID,任务ID]`。CI 使用仅该作业具备的 Actions 写权限取消所列
旧任务，拒绝当前提交和其他工作流；普通提交和 PR 不会执行此作业。取消后使用修正流程
和新的版本 tag 发布，不改写已有 tag。

已发布的版本号不能重复使用。如果某次发布在 tag 创建后失败，应修复代码并使用
新的版本号重新发布。

## 安装和更新 Paseo 插件

Paseo v0.8 支持从本公开仓库直接安装 Git 管理的插件：

```sh
paseo plugin install https://github.com/ZSA233/workspace-workbench.git \
  --path paseo-plugin \
  --ref stable \
  --id workspace-workbench-paseo \
  --json
paseo plugin update workspace-workbench-paseo --ref stable --json
```

`stable` 跟随最近一次通过验证的发布版本。开发分支使用 `main`：

```sh
paseo plugin install https://github.com/ZSA233/workspace-workbench.git \
  --path paseo-plugin \
  --ref main \
  --id workspace-workbench-paseo \
  --json
paseo plugin update workspace-workbench-paseo --ref main --json
```

首次使用时，先在 Paseo 的“设置 → 插件”中打开“启用插件”全局开关；如果插件显示为已启用但尚未运行，再执行 `paseo plugin reload workspace-workbench-paseo --json`。

`paseo plugin update` 是显式的拉取、构建、验证和激活流程，不会在后台自动更新。
更新时继续显式指定 `--ref`；部分宿主不会保存安装时的 ref，省略时会选择远程默认分支。
查看插件的 Git 来源、ref 和 commit：

```sh
paseo plugin ls workspace-workbench-paseo --json
```

插件 manifest 会使用提交的 lockfile 执行 `npm ci`，然后在 Paseo 激活前运行类型
检查。插件构建命令会在 Paseo daemon 主机上执行，请只安装信任的仓库。

固定版本可以使用 `vX.Y.Z` ref 或对应的 GitHub Release 压缩包。固定 tag 不会通过
`paseo plugin update` 自动跳到下一个版本，升级时需要显式切换 ref。

## 多主机开发与更新

Git 工作目录、已安装插件和项目扩展开关分别保存在各台主机。推送代码或创建 Release
不会自动更新其他主机的工作目录、目录安装或项目设置。

多机开发时，先将每台机器尚未提交的改动保存到独立分支并推送，再基于远程 `main`
合并、解决冲突并提交。已被新版覆盖的实现保留合并历史，使用新版行为；各开发目录
在工作区干净后通过 `git fetch origin` 和 `git merge --ff-only origin/main` 同步结果。
`stable` 由发布流程推进，本地稳定分支只快进到 `origin/stable`。

每台使用插件的主机都需要执行更新，并核对 daemon 的主机名／server ID、安装来源和
commit。正式安装使用上述 Git `stable` 来源；目录安装和固定 tag 需要显式迁移。
“话题”还需在对应项目启用扩展。服务连接及关注群属于项目设置，凭据只保存在主机的
秘密存储中；同步代码不会复制凭据、扩大关注群或改变服务采集／回复策略。

## Release 附件

GitHub Release 提供包含 Node 后端源码的
`workspace-workbench-paseo-VERSION.tar.gz` 和校验文件。Git 不可用、需要离线安装
或需要固定附件审计时，可以使用这些文件。压缩包不包含项目 JSON、SQLite 数据、
Socket、Agent 绑定或 secret。

正式插件使用 Node.js 22.14+，不再构建或下载 Python Workbench worker。项目配置中的
Python 仍可作为业务仓库运行时使用；插件发布前运行 Node 协议/生命周期测试，并用
`node paseo-plugin/scripts/verify-live.mjs` 在独立 Paseo home 中验证真实加载、重载与卸载。
