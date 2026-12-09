# 项目钉钉能力0.32.0正式同步

2026-12-09，功能76d47ea与可移植发现校验随
9a9056f9a8d08a9e7588a3fe745c7fe4f3be4cb5进入远端main并发布v0.32.0。
[正式流水线](https://github.com/ZSA233/workspace-workbench/actions/runs/48259940108)
通过，Release提供插件包和SHA256SUMS，stable与发布来源相同。

本机和Mac mini的宿主升级结果均为updated；随后重新查询插件清单，确认
同一提交、Git来源、enabled及running。实际安装包版本0.32.0，Skill1.1.0。
Mac mini的HTTPS Git访问失败后，通过同仓库的临时SSH传输配置完成正常宿主
更新；安装后按原字节恢复配置，未改变插件来源或另装插件ID。

配套Communications后端0.2.372已正式切换，Web仍为0.2.370；原连接、账号、
关注群和数据保留。YUVA设置RPC实际返回connectionState=available和一个
已授权来源，项目后端ready、宿主连接connected。没有为验证启用项目写权限。

项目统一配置、新Workspace会话自动准备、回执恢复、文件字节及桌面/手机界面
沿用本次已通过的定向与实际隔离宿主证据，未额外运行本地全量套件。
真实钉钉编辑、上传、通知与模型自动选技没有作为发布验收执行。

当前入口为「设置 → 钉钉文档与文件」。项目启用一次，已有会话需重新打开。
同步不改变宿主规划模式，也不向现有会话自动发送消息。
私有安装路径、原始宿主输出与截图保留在Git之外。
