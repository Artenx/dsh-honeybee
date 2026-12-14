# DSH-HoneyBee（DSHB）

<p align="center">
  <img src="assets/dshb-logo.jpg" alt="DSHB" width="80" />
</p>

<p align="center">
  <a href="README.en.md">English</a> | <a href="README.md">简体中文</a>
</p>

<p align="center">
  <strong>基于 deepseek-harness 的云端 Agent 工作台，随时随地开始实现你的想法</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-green?style=flat-square" alt="MIT" /></a>
  <a href="https://github.com/topics/dsh-plugin"><img src="https://img.shields.io/badge/topic-dsh--plugin-amber?style=flat-square" alt="dsh-plugin" /></a>
  <a href="https://github.com/deepseek-ai/deepseek-harness"><img src="https://img.shields.io/badge/upstream-dsh%400.3.0--rc.2-blue?style=flat-square" alt="upstream dsh 0.3.0-rc.2" /></a>
  <img src="https://img.shields.io/badge/status-developing-orange?style=flat-square" alt="status" />
</p>

DSH-HoneyBee 是一个 DSH 插件，用于把远程服务器和 Docker 容器接入本地 DSH，实现统一的节点管理、工作区绑定、远程执行、实例同步和离线迁移。

> 桌面版说明：DSH 桌面应用内部启动的是 `web` profile，dsh-honeybee 可直接在桌面应用的 **Plugins** 页安装。桌面版下 WebServer 仍绑定 `127.0.0.1`，本机回环请求自动放行认证门，因此桌面端无需登录即可使用；“认证”设置项仅在网页版显示。

---

## 核心能力

- 本地/SSH + 宿主机/Docker 两轴节点模型
- 文件、目录、Shell、子进程与 PTY 终端远程执行
- Docker 容器供给、资源限额、自动重启与状态监控
- 多实例节点、会话、附件和项目指令同步
- 远端会话按需导入与实时 relay 打开
- 配置数据加密离线归档与恢复
- Web 认证、桌面端和移动端管理界面优化

## 安装

### 前置要求

- Node.js `^24.22.3 || >=26.13.1`（DSH 0.3.0 要求）
- pnpm >= 11
- 一份可运行的 DSH 环境
- 使用 Docker 节点需目标宿主机预装 Docker Engine

### npm 安装（推荐）

```sh
dsh plugin --profile web add @artenx/dshb
```

安装后重启对应 DSH Web profile。

桌面应用用户：打开 DSH 桌面应用 → **Settings → Plugins → More**，搜索 `@artenx/dshb` 并安装；**安装或升级后请重启一次桌面客户端**，使插件的服务端与界面同时生效。

### 一键源码部署

```sh
curl -fsSL https://raw.githubusercontent.com/Artenx/dsh-honeybee/main/scripts/bootstrap.sh | bash
```

脚本自动检测 `dsh`（已存在则跳过，不存在则使用固定版本）、克隆仓库、构建并安装单一 `@artenx/dshb` 插件。完成后按提示启动对应 DSH Web profile。

常用覆盖项：`DSH_HOME`（默认 `~/.dsh`）、`PROFILE`（默认 `web`）：

```sh
DSH_HOME="$HOME/.dsh-prod" PROFILE=prod \
  curl -fsSL https://raw.githubusercontent.com/Artenx/dsh-honeybee/main/scripts/bootstrap.sh | bash
```

### 从源码安装

```sh
pnpm install
pnpm build
# 装入 web profile
./scripts/install.sh
dsh --profile web
```

## 使用

1. 启动 `dsh web`（浏览器）并完成首次登录，或打开 DSH 桌面应用直接使用（桌面版自动放行本机回环请求）
2. 进入 **设置 → 工作节点**，添加节点（SSH 或 Docker），可先「测试连接」
3. 在会话区「添加工作区」，选择在线节点并从目录树选取远端目录
4. 在会话中直接读写文件、执行命令——操作自动路由到节点侧执行
5. 对话下方的产物文件点击即按需下载查看
6. 多设备使用：在另一台设备的 DSH 上安装本插件并添加同步节点（SSH 指向本机），工作节点、工作区与会话即自动双向同步；远端会话更新只传输增量内容

## 同步

- **添加同步节点**：设置 → 同步节点 → 新建，填写对端 SSH 信息与远端 Web 端口，保存后可「测试 SSH 握手」，并通过 SSH 自动探测对端的 DSH 目录、profile 与 Web 端口
- **自动同步**：同步时机选「每 5 分钟」后，工作节点、工作区与会话按调度自动双向同步；同步进行中可随时「停止同步」
- **同步范围**：远端会话有更新时，下次同步只传输尾部增量事件；大附件通过磁盘级流式通道传输，不占用同步内存预算
- **会话归档**：同步覆盖本地版本前，本地未同步的修改会自动归档保留，可在会话归档列表恢复

## 文档

- [需求文档](docs/spec/requirements.md)
- [技术设计](docs/spec/design.md)
- [实施计划](docs/spec/tasklist.md)

## 许可证

[MIT](LICENSE)
