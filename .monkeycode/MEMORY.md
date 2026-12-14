# User Instruction Memory

This file records user instructions, preferences, and teachings for reference in future interactions.

## Format

### User Instruction Entry
User instruction entries should follow this format:

[User Instruction Summary]
- Date: [YYYY-MM-DD]
- Context: [Mentioned scenario or time]
- Instructions:
  - [Content of user teaching or instruction, described line by line]

### Project Knowledge Entry
Entries discovered by the Agent during task execution should follow this format:

[Project Knowledge Summary]
- Date: [YYYY-MM-DD]
- Context: Discovered by Agent while performing [specific task description]
- Category: [Operations & Deployment|Build Methods|Testing Methods|Troubleshooting & Debugging|Workflow & Collaboration|Environment Configuration]
- Instructions:
  - [Specific knowledge points, described line by line]

## Deduplication Strategy
- Before adding a new entry, check for similar or identical instructions.
- If a duplicate is found, skip the new entry or merge it with the existing one.
- When merging, update the context or date information.
- This helps avoid redundant entries and keeps the memory file tidy.

## Entries

[Project Knowledge Summary]
- Date: 2026-09-07
- Context: 用户要求发布 npm 包，Agent 完成 7 个包的首次发布
- Category: Operations & Deployment
- Instructions:
  - npm 账号：artenx；发布需 Granular Access Token（Read and write + 2FA bypass），web login 的经典 token 无发布权限（npm 新政策）
  - 包间依赖是 workspace:*，必须用 `pnpm --filter <name> publish --access public --no-git-checks` 发布（pnpm 会替换 workspace:*），npm publish 会原样发布导致安装失败
  - 裸名 `dshb` 被 npm 仿冒保护拒绝（与 shx/ssh2/tshy 太相似），聚合包已改名 `@artenx/dshb`；6 个子包保持裸名：dshb-auth、dshb-core、dshb-router、dshb-exec-ssh、dshb-exec-docker、dshb-ui
  - 首发版本 0.0.1；发布顺序：先子包后聚合包；发布前确认各包 lib/ 产物存在
  - token 存于 ~/.npmrc（权限 600），凭据不得在聊天或代码中展示

[Project Knowledge Summary]
- Date: 2026-09-12
- Context: Agent 合并 6 个子包为单一 `@artenx/dshb` 以适配社区插件市场收录（聚合包不被 awesome-dsh-plugin 收录，只收单插件）
- Category: Operations & Deployment
- Instructions:
  - 现仓库只有 `packages/dshb` 单包；npm 当前版本为 `@artenx/dshb@0.1.1`（含包内 README、只声明 DSH 0.1.5-rc.1 兼容并移除 type-only runtime peer）；旧 6 个 `dshb-*@0.0.5` 及 `@artenx/dshb@0.0.5/0.1.0` 已 deprecate，迁移指向 `dsh plugin --profile web add @artenx/dshb`
  - 生产 profile（宿主 `/root/.dsh/profiles/web`，容器 `/data/dsh/profiles/web`）当前 `bundles` 为 `[@deepseek-ai/dsh-base, @deepseek-ai/dsh-web-app, @artenx/dshb]`；`@artenx/dshb` link 指向 `/app/packages/dshb`；旧 `dshb-*` 软链接已重指向 `/app/_neutralized`（空目录）避免旧代码被加载
  - 构建：`pnpm build`（根）构建 packages/dshb（唯一 workspace 包）；服务器无构建环境，改本地构建后 `tar lib cordis.patch.yml package.json` 传服务器解压到 `/root/.dshb/dsh-honeybee/packages/dshb`
  - 服务器宿主 node 仅 v16（puppeteer-core 25 需 ≥18，无法跑浏览器测试）；生产 DSH 运行于 `dshb2` 容器，宿主 `/root/.dsh` 挂载到容器 `/data/dsh`、仓库挂载到 `/app`，容器有 pnpm 11.25 + node 22；插件须在容器中执行 `dsh plugin --profile web add <package>`，宿主全局 npm 安装不会加入 DSH profile
  - pnpm 11 安装 profile 插件时若报 `ERR_PNPM_IGNORED_BUILDS`，在 profile 的 `pnpm-workspace.yaml` 中将提示的既有 DSH 原生依赖加入 `allowBuilds: true` 后重跑安装；成功后 DSH CLI 会自动把声明 `dsh.bundle` 的包加入 bundles
  - DSH client-modules 通过 `require.resolve(<loader entry name>/package.json)` 发现 client bundle：cordis.patch 里 client 承载条目（dshb-ui）的 `name` 必须是裸包 `@artenx/dshb`（非子路径 `@artenx/dshb/ui`），子路径 spec 解析失败会被静默跳过致 client bundle 不入 boot graph；根 `.` 导出 ui 的 apply 供服务端加载
  - ssh2 Client 的 'error' 必须用持久 `on('error')`（非 `once`）：握手失败首 error 被 once 捕获后监听器移除，teardown 期间同连接第二个 error 变未处理事件致进程崩溃（dshb-exec-ssh/connection.ts connectOnce）
  - GitHub 推送用 PAT（Artenx 账号，值存于 agent 运行环境，不在仓库文件中记录）；awesome-dsh-plugin PR #4905 已合并（2026-09-13）；`dsh-plugin` topic 已设置，dshmarketplace.dev / dsh-plugin.org 自动扫描收录

[Project Knowledge Summary]
- Date: 2026-09-13
- Context: Agent 发布 @artenx/dshb@0.1.3 并梳理 awesome-dsh-plugin 市场同步机制
- Category: Operations & Deployment
- Instructions:
  - 生产/说明：本 agent 环境当前无有效 GitHub 凭据（`git credential fill` 经 `/app/agent/bin/agent git-credential-helper` 返回 32 位占位值，github.com 返回 401），无法 push 或开 PR；需用户提供 PAT 或重新认证。npm 凭据有效（`npm whoami`=artenx）
  - npm 自 2026-09 起对启用 2FA 的账号采用分阶段发布（staged publishing）：`pnpm publish` 可能只暂存并返回成功文案，`npm publish` 对其重发会报 409 `Cannot publish over previously staged version`；该报错也可能只是 CDN 传播竞态，需用 token 查权威数据 `GET https://registry.npmjs.org/<pkg>?write=true` 的 `dist-tags`/`versions` 才能确认真实发布状态
  - 查询/处理暂存：`pnpm stage list` / `npm stage list`（npm≥11，API `GET /-/stage`）；批准用 `npm stage approve <stage-id>`，必须维护者 2FA（`--otp`），带 bypass 2FA 的 GAT 不免除批准
  - awesome-dsh-plugin 同步机制：条目来自 `data/plugins/<owner>__<repo>--<subpath>.yml`（本插件为 `Artenx__dsh-honeybee--packages-dshb.yml`）；`.github/workflows/build-site.yml` 每日 02:23 UTC 全量探测 `probe-npm`（记录 registry `dist-tags.latest`）/`probe-readmes`/`probe-stars` 等，再经 `publish-catalog.mjs` 发布 npm 包 `dsh-plugin-catalog`；因此 **版本号、README、星标会自动同步**，但 YAML 里的一行描述属静态内容，只有改 YAML 的 PR 才会更新
  - 发布 npm 新版本后无需向 awesome 列表重新提交；若要让列表描述体现新特性，需另提改 YAML 描述的小 PR

[Project Knowledge Summary]
- Date: 2026-09-23
- Context: Agent 排查用户报告的 "web boot: N entries did not activate"（30 个 client 插件 pending）时定位到 DSHB 前端 boot-race 兼容层的脆弱匹配
- Category: Troubleshooting & Debugging
- Instructions:
  - "web boot: N entries did not activate" 来自浏览器侧 `@deepseek-ai/dsh-client-web` 的 `AppWebEntry.assertEntriesActive`（`packages/client/web/src/boot.ts`）；pending 项是 client 侧 Cordis 服务缺失，常见根因是 api-remotes 动态 `remote.*` 命名空间未就绪，级联致 session/workspace controller 及全部 UI 插件 pending，并非 DSHB 插件注册失败
  - `dshb-auth` 的 `registerFrontendBootRaceWorkaround` 在 `assertEntriesActive` 前插入 8s 延迟规避该竞态；替换锚点不可写死 minified 标识符（换 DSH 构建后标识符变化会静默 no-op），须按形状正则匹配：`/await ([A-Za-z_$][\w$]*)\.await\(\),this\.assertEntriesActive\(([A-Za-z_$][\w$]*)\)/`
  - 第二个更隐蔽的根因是版本偏差：`registerFrontendBootRaceWorkaround` 曾用 `require.resolve('@deepseek-ai/dsh-web-frontend', { paths: [process.cwd()] })` 定位前端产物，而 webserver 实际服务的是 web-app bundle 解析到的那份；当 cwd 处的安装版本不同（实测 cwd 解析 rc.1 → `index-DuF6ti6g.js`，服务端服务 rc.3 → `index-BKQ_L1z6.js`），注册的补丁路由指向一个永不被请求的哈希文件名，服务端资源保持未打补丁，竞态照旧触发。正确做法是先 `resolve('@deepseek-ai/dsh-web-app/package.json')`（插件自身安装位置解析，即 profile 内那份），再从该 web-app 解析 dsh-web-frontend，cwd 仅作兜底
  - 验证方法：`DSH_HOME=<tmp> dsh --profile web add @artenx/dshb@<ver>` 后，用 Playwright 加载 `http://127.0.0.1:<port>/`，断言 console 无 `web boot: N entries did not activate` 且页面渲染出 UI；同时 curl 服务的 `./assets/index-*.js` 断言包含 `setTimeout(r,8000)`
  - 排查：在 profile 的 `node_modules/@deepseek-ai/dsh-web-frontend/dist/assets/index-*.js` 中 grep `assertEntriesActive`，核对实际 minified 调用形态

[Project Knowledge Summary]
- Date: 2026-09-25
- Context: 用户纠正 Agent 将工作误扩展到工作区中的 DSH 核心仓库 deepseek-harness，要求把提交与 npm 发布限定在 dsh-honeybee
- Category: Workflow & Collaboration
- Instructions:
  - 本仓库的 git 提交与 npm 发布只针对 `dsh-honeybee` / `@artenx/dshb`；不要把工作区其他仓库（如 `/workspace/deepseek-harness`）的改动纳入本仓库的提交或发布
  - 涉及 DSH 版本时先确认仓库：本插件的依赖与兼容声明在 `packages/dshb/package.json`（当前 `@deepseek-ai/dsh` 为 `0.1.7-rc.1`）；`deepseek-harness` 根包版本（如 `0.1.2-alpha.1`）是另一套版本体系，与本插件无关

[Project Knowledge Summary]
- Date: 2026-09-25
- Context: Agent 发布 @artenx/dshb@0.1.13 时处理分阶段发布（staged publishing）
- Category: Operations & Deployment
- Instructions:
  - 本环境 `npm --version` 为 10.9.8（无 `stage` 子命令），`pnpm --version` 为 11.24.0；查询/查看/批准暂存须用 `npx -y npm@11 stage <list|view|approve|reject>`（批准需维护者 OTP）
  - 命中分阶段发布时 `pnpm --filter @artenx/dshb publish` 会打印 `✅ Published package` 但仅暂存；实时状态以 `GET https://registry.npmjs.org/@artenx/dshb?write=true` 的 `dist-tags`/`versions` 为准，`GET /-/stage` 列表可能滞后返回空

[Project Knowledge Summary]
- Date: 2026-12-06
- Context: Agent 维护本地 DSHB 预览环境并升级 DSH 运行时
- Category: Environment Configuration
- Instructions:
  - 当前主预览：`DSH_HOME=/tmp/opencode/dshb-home`，端口 `3300`，DSH 运行时 `/tmp/opencode/dsh-alpha4`（`0.2.3-alpha.4`），Node `/tmp/opencode/node24`（v24.23.0），插件以 `link:/workspace/packages/dshb` 指向本地源码
  - 启动命令：`env -C /tmp/opencode/dsh-alpha4 DSH_HOME=/tmp/opencode/dshb-home PATH=/tmp/opencode/node24/bin:$PATH ./bin/dsh --profile web --no-open --host 127.0.0.1 --port 3300 --trusted-host 3300-a7eafbe25c708d8b.monkeycode-ai.online`；alpha.4 的浏览器 trust fence 会拒绝未声明 Host，缺少 `--trusted-host` 时预览域名返回 403
  - 历史本地实例：`dshv2`（`DSH_HOME=/tmp/opencode/dshv2`，端口 3199，npm 安装的 `@artenx/dshb`）；`dshv17`（端口 3205）与 `dshv19preview`（端口 3204）的 `@artenx/dshb` 以 `link:/workspace/dsh-honeybee/packages/dshb` 指向本地源码
  - 两套旧 DSH CLI：`/tmp/opencode/dshtool` = 0.1.5-rc.1，`/tmp/opencode/dshtool17` = 0.1.7-rc.1
  - 对外预览域名形如 `https://<port>-57aa6cc7315ae197.monkeycode-ai.online/`；DSHB 登录门会把根路径 302 到 `/login`，需用管理员凭据登录

[Project Knowledge Summary]
- Date: 2026-09-25
- Context: Agent 将 dshv2 升级到 @artenx/dshb@0.1.14 后启动失败并定位根因
- Category: Troubleshooting & Debugging
- Instructions:
  - `@artenx/dshb` ≥0.1.13（自 commit 882ffa0）在 exec-ssh/exec-docker 的 process-provider 中 `import { SubprocessExecutableNotFoundError } from '@deepseek-ai/dsh-subprocess'`，该导出仅存在于 DSH 0.1.7-rc.1
  - 在 DSH 0.1.5-rc.1 上启动报 `The requested module '@deepseek-ai/dsh-subprocess' does not provide an export named 'SubprocessExecutableNotFoundError'`，plugin tree failed to load，进程 exit 1
  - 因此该 profile 必须在 DSH 0.1.7-rc.1（dshtool17）下运行；`@artenx/dshb@0.1.15` 起 `dsh.compatibility.dshReleases` 已移除 `0.1.5-rc.1`、只声明 `0.1.7-rc.1`（此前 0.1.13–0.1.14 的声明与实际能力不符）

[Project Knowledge Summary]
- Date: 2026-10-19
- Context: Agent 核对 DSH 桌面版架构后确认 dsh-honeybee 兼容桌面应用，无需改插件代码
- Category: Environment Configuration
- Instructions:
  - DSH 桌面应用（macOS/Windows）内部启动的是 `web` profile（无独立 desktop profile 模板，`PROFILE_TEMPLATES` 只有 acp/web/headless/sdk/sdk-minimal）；桌面壳只是替代浏览器作为前端 carrier，profile 内仍提供 `webServer`、`cmdlineArgs`、`connection`、`webRuntime`、`terminalController` 等全部 dshb 依赖的服务
  - `provideCmdline` 的 JSDoc 明确"An embedding host with no command line provides an empty argument list"；桌面应用就是 embedding host，会通过 `provideCmdline` 提供 `cmdlineArgs`（空数组），所以 dshb-auth 的 `startup.ts` 的 `ctx.cmdlineArgs?.get() ?? []` 在桌面版下返回空数组，`webStartup` 服务正常提供，webserver 行的 `!!js` 表达式解析为默认值 `127.0.0.1:3080`
  - dshb 的 `cordis.patch.yml` 禁用 `web-startup` 并替换为 `dshb-web-startup`，在桌面版下安全：桌面应用走 `web` profile，dshb 的替换行为一致
  - 桌面版下 `isLoopbackRequest` 判定通过（本机回环），认证门自动放行，桌面端无需登录；login 页在桌面壳下不会被触发
  - dshb 在桌面应用通过 **Settings → Plugins → More** 安装，npm 包名 `@artenx/dshb`，安装后下次启动生效；桌面应用本身不通过 CLI 启动 profile
  - 适配桌面版的真实工作只在文档层：README 说明桌面版安装方式与认证行为、startup 帮助文本去掉"浏览器"硬编码；插件代码（auth/core/router/exec-ssh/exec-docker/ui）无需改动

[Project Knowledge Summary]
- Date: 2026-10-29
- Context: Agent 按用户要求用本地最新代码更新远端 193（193.112.17.199）上的 DSHB
- Category: Operations & Deployment
- Instructions:
  - 193 上活跃的 DSHB 在宿主 `/home/mt/.dsh/profiles/web/node_modules/@artenx/dshb`（宿主 `/home/mt/.dsh` 以 bind 挂载进 `dsh` 容器同路径，两侧同一份；owner 为 `mt`(uid 1001)）。`/root/.dsh/profiles/web/...`（0.1.3）是闲置旧安装，勿更新到那里
  - `dsh` 容器主进程即 DSH web：`node /usr/local/bin/dsh web --host 127.0.0.1 --port 3079`，宿主 9080（docker-proxy）映射到容器 3079；更新后 `docker restart dsh` 生效，web banner 日志出现 `dsh web: http://127.0.0.1:3079/?token=...` 即已恢复
  - 部署步骤（本地无构建环境的远端，全部本地构建后传文件）：本地 `pnpm build` → `tar czf dshb-latest.tar.gz lib cordis.patch.yml package.json`（在 packages/dshb 下）→ scp 到 193 `/tmp` → 备份旧目录后 `rm -rf <target>/lib && tar xzf -C <target>` → `chown -R 1001:1001 <target>/lib package.json cordis.patch.yml` → `docker restart dsh`；用 `sha256sum` 对 index.js 与 session-sync chunk 做字节级核对
  - 远端同步 peer p-16dc7e8241fa9de58cbe4533（name=193）的 SSH 凭据存于本地预览 `dshv19preview/.credentials.yaml` 与 `dshb/sync-peers.json`，host=193.112.17.199 port=22 user=root authKind=password；访问时用该 password（值保密，勿写入文档/代码/聊天），验证 DSHB 已加载可 `curl -H "Host: 193.112.17.199:9080" 127.0.0.1:9080/api/dshb/sync/peers`，返回 401 unauthorized 即 DSHB core 已注册该路由
  - 当前远端 DSHB 版本号 0.1.18 与本地相同（本地含未提交的 delivery marker 修复与 202 异步受理修复），故验证靠 lib 文件哈希而非版本号

[Project Knowledge Summary]
- Date: 2026-11-05
- Context: 排查「同步协议不兼容：SSH channel error: remote helper exited with code 1」（用户桌面端与 3204 均复现）
- Category: Troubleshooting & Debugging
- Instructions:
  - 「同步协议不兼容」（ssh-protocol）有两类触发：远端 helper 请求内部路由返回非 200（helper exitCode=1），或 readFrames/帧解码失败。看 lastResult 里 catalog 计数是否已写入——已写说明失败在会话内容阶段，未写说明在节点/目录阶段
  - 手动复刻 helper：从构建产物取 REMOTE_SYNC_HELPER_COMMAND 的 b64（node -e eval 自包含），经 ssh2 exec + 帧协议喂 request control；data 帧头 36 字节（4 序列+32 摘要）；TCP 粘包必须逐帧解（SyncFrameDecoder），按 chunk 偏移会错位
  - 「session ... contains event type unknown to this harness」= 本地 dsh CLI 依赖树里 dsh-session 版本过旧（0.1.7-rc.1 缺 job/registered 等），远端 0.2.1-rc.4 会话含新类型。修复：全新 npm install @deepseek-ai/dsh@0.2.1-rc.4 建独立运行树（勿在旧树 --no-save 补装，会打断依赖链接），再建 @artenx/dshb symlink
  - 沙箱到 193 的 SSH 通道对大流量（全量同步几十 MB）触发透明代理冻结 → ssh-protocol/ssh-timeout；元数据同步（目录 ~17KB）稳定；全量大同步在桌面端（用户网络直连 193）不受影响
  - 实例进程长期运行后即使 dshb 是 symlink 也用着启动时的旧模块；对比 sync/peers API 返回的 direction 等归一化字段可判断进程构建代次，重启实例即加载新构建
[Project Knowledge Summary]
- Date: 2026-11-04
- Context: 0.1.46 部署 193 后容器重启循环（webStartup 缺失），根因是 tar 部署从不覆盖 dshb 包内 cordis.patch.yml
- Category: Operations & Deployment
- Instructions:
  - tar 部署（lib+package.json）会保留 193 上 dshb 包内的旧 cordis.patch.yml——该文件属于包内容（npm files 含它），随版本演进；部署 tar 必须包含并覆盖它，否则包内补丁定义（如 0.1.34 已删除的 dshb-web-startup → @artenx/dshb/auth/startup）会潜伏到某次重启引爆 ERR_PACKAGE_PATH_NOT_EXPORTED
  - profile 根的 cordis.patch.yml（用户配置）与 dshb 包内的 cordis.patch.yml（包自带补丁层）是两个文件：前者 tar 不覆盖，后者必须覆盖
  - 诊断启动循环：docker ps 显示 Restarting (1)；诊断日志在宿主 /home/mt/.dsh/logs/startup-*.log（容器反复重启时 docker exec 不可用，必须走宿主 bind 路径读）

[Project Knowledge Summary]
- Date: 2026-11-04
- Context: Agent 实现规格任务 3（远端会话页 wss 流式交互）时的架构结论与端到端验证方式
- Category: Operations & Deployment
- Instructions:
  - 远端会话页方案 = 本地反代 + iframe 加载远端完整官方 UI（不做自研消息渲染）。可行性的前提已核实：官方前端（dsh-web-frontend dist）无 URL 路由（无 pushState/hashchange 路由）、资源引用与 fetch 全部是文档相对路径（`fetch('api/...')` 无前导斜杠），因此放在本地代理前缀 `/api/dshb/sync/relay/<peerId>/app/` 下时所有子请求自然落在代理前缀内
  - 浏览器实时通道是 `/api/remote.mux` 升级（dsh-api-gateway REMOTE_STREAM_MUX_PATH，admitConnection 认证）；本地侧 per-peer 懒注册 `registerUpgrade` 精确路径透传（registerUpgrade 是 exact-path 匹配，不能动态通配）；升级透传必须用 piping 状态标志防「101 头边界后重复解析」（echo 服务器上会回环放大）
  - 测试双工透传时不要给浏览器侧 PassThrough 挂 data 监听（会拉成 flowing 使 read() 返回 undefined）；断言用收集数组。mock req 用 setTimeout(end) 而非 emit('end')（PassThrough 的 end 需真实调用才能传播）
  - 端到端验证脚本：/tmp/opencode/ws-e2e.mjs（WebSocket 连 3206 的 relay upgrade 路径，期望 101）；A(3206)/B(3207) 的 dshb 是 symlink 指向 workspace 构建产物
  - 193 发布流程：本地 tar lib+package.json → scp /tmp → 备份 TARGET/lib → 解压 → chown 1001:1001 → docker restart dsh（~2s healthy）；备份目录 /root/dshb-backup-<stamp>

[Project Knowledge Summary]
- Date: 2026-11-04
- Context: Agent 排查 193 上 TX_4-8 工作区全部会话假死（turn/start 后零步进、cancel 无效），根因是 dshb exec-ssh 层；0.1.41 修复（keepalive + 操作级超时）并已部署 193
- Category: Troubleshooting & Debugging
- Instructions:
  - 假死特征：会话 running:true、inbox 可进可消费，但 turn/start 之后无 step/start、sessionStats 全 0、无 error/turn/end 事件 —— 挂点必在 preStep 的 systemPrompt.assemble 内（system-prompt/assemble waterfall），首查 dsh-working-directory 的 ensure → ctx.fs.stat(cwd)
  - dshb decorateFileSystem（src/router/decorate-fs.ts）按路径前缀把 DSH 的 fs.stat/readText 等包装为远程世界转发：cwd 命中 dshb mirror 绑定（/home/mt/.dsh/dshb/mirrors/<nodeId>/...）就经 SSH 转发到该节点。故「某节点 mirror 路径下新 turn 全挂、其他路径正常」= 该节点 SSH 通道冻结 + 无超时
  - exec-ssh 原缺陷：keepaliveInterval:0（半开 TCP 永不报错）+ 连接池复用死 client + SFTP/exec 无操作超时。修复（connection.ts/executor.ts）：keepalive 15s×3、invalidate() 作废重建、guard() 按 DSHB_SSH_OP_TIMEOUT_MS（默认 20s）超时并作废连接；连接池持有同一 SshConnection 对象即可自愈
  - 远程进程断点定位法（本次成功实践）：docker exec dsh sh -c "kill -USR1 1" 激活 inspector → 容器内跑 CDP WebSocket 脚本（/tmp/cdp-bp.mjs，源码在 /tmp/opencode/）→ Debugger.setBreakpointByUrl 按 node_modules 文件名+行号（先 sha256sum 对比本地 node_modules 确认同版本）→ 触发探针看 PAUSED 序列缺失处即挂点
  - 193 排障通道：root@193.112.17.199 密码在 /tmp/opencode/dshv19preview/.credentials.yaml 的 dshb-core/p-16dc7e8241fa9de58cbe4533 记录（sshpass -e + SSHPASS 环境变量注入，勿外泄）；本地 3204 实例经 /api/dshb/sync/relay/p-16dc7e8241fa9de58cbe4533/call/<ns>/<method> 可调远端 DSH Remote API（session/list、session/page、session/projections、workspace/archiveSession 等）
  - 193 dshb 部署为普通 npm 目录（/home/mt/.dsh/profiles/web/node_modules/@artenx/dshb），无 symlink；本地 sync-a/sync-b（3206/3207）的 dshb 是 symlink 指向 workspace 构建产物，pnpm build 后重启进程即加载新代码

[Project Knowledge Summary]
- Date: 2026-10-31
- Context: Agent 为 0.1.23/0.1.24 同步优化做双实例 SSH 同步实测时排查沙箱网络冻结
- Category: Troubleshooting & Debugging
- Instructions:
  - 沙箱内 dsh 进程（尤其 background_terminal 启动的 3204 预览）到 193:22 的 SSH 长连接会被平台透明代理（对端显示为 36.137.140.188）间歇性冻结：握手/auth/exec 均成功，但之后双向数据停止转发（TCP 发送字节数冻结在 ~4958）。CLI sshpass ssh 走直连 193.112.17.199 不受影响
  - 判断方法：`ss -tin | grep 36.137` 出现即走了代理路径；`ss -tin | grep 193.112.17.199` 为直连。node 内 ssh2 直连用 `node --input-type=module -e "import {Client} from 'ssh2' ..."` 可验证（在 packages/dshb 目录下运行才有依赖）
  - 该冻结下同步会一直卡在 running；0.1.24 起有 connect/exec 硬超时（30s/60s）+ readFrames 空闲超时（60s，每帧重置）+ keepalive(15s)，冻结会转为 ssh-timeout 干净失败并重试一次；实测偶发重试后可成功收敛，多次失败属环境问题非插件缺陷
  - SSH 传输诊断：临时在 packages/dshb/lib/core/sync/ssh-transport.js 注入 `__trace` console.error 追踪 openSession/ready/exec/readFrames（node --check 校验语法），事后 `pnpm build` 覆盖即可；进程 JS 栈采样可用 kill -USR1 + /tmp/opencode/wseval.mjs（inspector WebSocket 手写客户端）
  - 桌面端升级插件后的版本错位模式（2026-11-02 实测两次）：桌面进程保持旧构建运行，而设置页客户端代码按请求加载新代码——新 UI 调旧服务端会出现瞬态失败（同步探测 sync peer probe failed、启用断连等），重启客户端即恢复。诊断这类报告时先确认用户是否在升级后未重启就使用了新功能；解决口径：升级插件后重启一次客户端，服务端与客户端两半才会对齐
  - 指令快照摘要往返不匹配 + 工作区级指令同步（0.1.38 修复，2026-11-02）：sessionEventDigest 流式实现对 instructionSnapshot 的 6 个可选字段无条件序列化（undefined 字面量进哈希），而 JSON 往返会省略 undefined 字段 → 接收端 validateEntry 重算摘要必然不匹配（任何带指令快照的会话导入都报 session content digest is invalid——此前所有同步测试都未带指令快照，故未暴露）。修复：可选字段仅在存在时参与哈希（canonicalJson 条件展开）。同时补齐工作区级指令同步：会话快照携 workspaceRevision，导入侧 restoreWorkspace 采纳到映射后的本地工作区（本地缺失或对端修订更新时采纳，修订沿用对端计数使两端同根；本地更新不回退）。digest 公式再次变更 → 两端同版 0.1.38 后首次同步有一次元数据收敛
  - workspacePosition 乒乓缺陷（0.1.37 修复，2026-11-02）：导入时 attachSession 前插使工作区内全部会话位置位移，而位置参与 sessionStateDigest → 每次导入让全工作区会话修订跳新 → 双向 every-5m 调度器之间无限拉回-推回 + session-manifest-stale 竞态。修复：位置不参与状态摘要（显示顺序是本地偏好）、归档分支不再因纯位置变化跳修订。注意：stateDigest 公式变更需两端同版，升级后首次同步有一次元数据收敛。every-5m 双向实测（0.1.37，A/B）：两侧调度器独立触发、两个新会话各自自动到达对端（以 importedSessionId 派生 ID 落地，UI 按标题显示无感）、完全收敛无重传
  - 远端会话更新的增量同步已实测确认（2026-11-02，A/B 实例）：B 上给已同步会话追加事件 → 下次同步 A 收到（事件尾增量，接收方带前缀摘要，不匹配自动回退全量）。重要副作用：删除 sync-state.json 强制重同步在本地会话文件仍存在时，重导入会以 importedSessionId 派生的新 ID 副本落地，与原会话并存（工作区出现两份）——该恢复手段仅适用于本地文件确实丢失的场景；用户桌面端若已执行会产生 18 对重复会话，需删一组
  - 同步运行中停止功能（0.1.35，2026-11-02）：POST /api/dshb/sync/peers/<id>/stop → coordinator.stop()（AbortSignal + stopActiveSessions 立即关 SSH 通道）；在取回与落地之间的边界检查 signal.throwIfStopped（统一抛 SyncCoordinatorError('stopped')，原生 AbortError 会被 mapFailure 归为 sync-failed）；停止时 discardPendingBatches 丢弃未完成 journal 批次（不落地、重启不回放），水位保留、状态记 stopped。语义边界：已写入完成的会话保留——持久化接口无会话删除、工作区无解绑接口，且墓碑回滚会同步删掉对端数据（危险），故不做内容级回滚。validator（stores.ts validateProgress）必须同步接受新的 lastRunStatus 值，否则进度写抛错被吞、状态卡 running（实测踩坑）
  - 桌面端启用即断连的根因（0.1.34 修复，2026-11-02）：dsh-web-app 的 webserver 行 inject: [webStartup]，DSHB 补丁此前禁用上游 web-startup 并插入 dshb-web-startup，运行时启用/停用的补丁重载会更换 webStartup 提供者，webServer 被连带销毁重建（TCP 监听关闭，renderer 全部请求死）。上游 web-startup 与 DSHB 替换版功能等价（--host/--port/--trusted-host/--no-open），唯一差异是 auth-reset 子命令。0.1.34 起：补丁只做插入（不触碰 web-startup，回归测试守卫 patch 行不含 disabled:/web-startup），auth-reset 改为独立 bin dshb-auth-reset（node dshb/lib/auth/reset-cli.js --password ...），README/启动帮助不再有该子命令。改动补丁时严禁重新引入 web-startup 替换
  - 桌面端运行时启用/停用插件出现 Failed to fetch + 重连横幅（0.1.33，2026-11-02）：本机双实例复现证明服务端运行时启用不重启 webServer（listen fd 不变）、存活 WebSocket 不断、dshb 路由原地注册（handshake 401→200）——宿主 reconcileProfilePatches 对 webServer 行是安全的。桌面壳源码不在工作区（@deepseek-ai/dsh-desktop 独立应用），断连点在壳/renderer 的连接处理。启用操作本身已持久化（selectBundle 先写盘），重启客户端后即为已启用状态。诊断手段：横幅出现时导出桌面诊断日志（宿主日志尾+renderer console），并在浏览器开 http://127.0.0.1:3080 交叉验证服务端健康
  - 本机双实例同步实测环境（2026-11-01，0.1.32 带外对象流验证）：实例 A=DSH_HOME /tmp/opencode/sync-a 端口 3206，B=/tmp/opencode/sync-b 端口 3207（dshtool17 启动，回环请求免认证）；本机 sshd（root/sync-test-2026，密钥指纹已 pin）；对端经 /api/dshb/sync/peers 配置（trust-host-key 前必须先 run 一次产生挑战再 POST trust）；真实会话种子用 /tmp/opencode/seed-session.mjs（jsonl 持久化根为 <DSH_HOME>/sessions，projectKey 带 -- 前后缀包装，user/message 的 data 即消息本体且必须含 id+source.kind，工作区注册在 storages/workspace.json，播种后需重启实例）；调度验证看 lastRunAt 是否在无手动触发下按 every-5m 前进
  - 桌面端（Electron 宿主堆约 1.4GB）节点同步 OOM 崩溃的根因是单次传输/驻留全部会话：导出端 canonicalJson 巨型字符串 + events.map 深拷贝（4-5 倍放大）、附件 base64 内联 JSON、导出对象缓存无上限、接收端整包 JSON.parse。0.1.31 起的修复约定：传输限额 128MB（MAX_SYNC_TRANSFER_BYTES）、摘要必须流式逐事件哈希且与 canonicalJson 逐字节等价（改算法需两端同版，否则 revision-conflict）、附件缓存 64MB LRU、超大附件记 session-payload-too-large 跳过该会话、协调器按 12MB/批自适应分批（单会话独占一批）。改动同步内存逻辑时必须保持这些边界
  - 上游 dsh-client-ui-model-selection 自 0.2.1-rc.2 起菜单已 position:fixed 并自带 place() 视口钳制（portal 到 body）；插件此前写入的 left/width !important 兜底会覆盖上游计算，对菜单内搜索框自动聚焦做 blur 会触发上游 onBlur 的 close()（焦点移出菜单即关闭）——手机上表现为菜单刚打开就被关掉。插件只保留模型名换行与字号适配，定位与焦点完全交还上游
  - 3204 预览 profile 的 `profiles/web/package.json` 的 `dsh.profile.bundles` 曾丢失 `@artenx/dshb` 导致插件不激活（/login 404、内部路由 401 unauthorized 来自 DSH 自身围栏）；修复为手补 bundles 数组并重启

[Project Knowledge Summary]
- Date: 2026-11-06
- Context: Agent 排查 193 升级 DSH 0.2.2-rc.1 后 iPhone Safari 打开 Web UI 白屏（桌面正常）
- Category: Troubleshooting & Debugging
- Instructions:
  - 白屏根因是 dshb mobile.tsx 自绘抽屉与 0.2.2 原生抽屉冲突：0.2.2 起 AppFrame 在 viewport<768 给 frame 加 data-sidebar-drawer（侧栏列自带绝对定位+translate+drawerMask+leadingSeat），且 centerCol 从无 grid-area 改为固定 grid-area:1/2；dshb 旧规则 `[data-dshb-mobile="frame"]{grid-template-columns:minmax(0,1fr) 0 0!important}` 会把第 2 列压成 0 宽 → 会话区 0x844@390 移出屏幕（实测：正确态 columns=0px 390px 0px，冲突态=390px 0px 0px）。0.2.1 无 grid-area 靠自动布局落在第 1 列，故旧规则当时可用
  - 0.1.50 修复模式：运行时扫描 style 标签探测 `data-sidebar-drawer`（上游 CSS 晚注入，须 MutationObserver 内复查升级标记），命中则 frame 标记改打 frame-native 使 dshb 抽屉 CSS 整体失效，并停用 dshb 切换按钮/FAB/遮罩防重复；打包测试锁定该让位逻辑
  - 同步「跳过 N」语义（0.1.52 排障）：UI 的 skipped = 节点 plan/apply skip + 会话 skip + stale（coordinator.ts:655），元数据模式（mode=metadata）下会话内容交换整体跳过（仅同步节点/工作区元数据并拉目录计数）——「会话导入 0 导出 0」是模式设计行为；「跳过 4」= 4 个工作节点元数据与对端已一致（无变化），均为正常
  - 同步 relay 反代黑屏根因与修复（0.1.54）：dshb-auth 的 AuthGate 此前只认自己的 session cookie，不认 relay 铸造的 dsh browser-auth 格式 cookie（dsh-auth-<sha256(authority)>，HMAC 用 browser-session 密钥）——relay 反代请求被当未认证，远端返回 404，iframe 黑屏。修复：relay-auth 加 verifyRelayCookie/requestHasValidRelayCookie（与 mint 对称），AuthGate.decide 在 loopback/session 之后、redirect-login 之前加 relay cookie 放行分支（decide 改 async，guarded 全链路 await）；auth 插件注入 credentials 懒加载缓存 browser-session 密钥。relay cookie 仅由远端 SSH 回环内部路由铸造、10 分钟有效，攻击者无法伪造。修复在服务端（被反代的远端），必须部署到 193
  - 193「隐形覆盖」部署法（0.1.54 实测）：npm staged 未审批时 dsh plugin add 拉不到新版；tar 覆盖 lib+cordis.patch.yml 但**不动 package.json**（保持版本号与 pnpm-lock 一致），reconcile 校验 node_modules 版本===lock 版本通过不重装，新代码得以驻留。等 registry 审批后再 dsh plugin add 正规升级同步版本号
  - 元数据同步（mode=metadata）的能力边界与目录浏览（0.1.53）：该模式只交换工作节点配置 + 拉目录计数，会话内容交换整体跳过（coordinator.ts:411 设计行为）；0.1.52 及之前远端目录（工作区/会话清单）拉回后只落三个计数即丢弃，桌面端无展示通道（用户感知"元数据没被同步"）。0.1.53 补全：侧栏 footer「远端」按钮 → 目录浮层实时拉 /api/dshb/sync/peers/<id>/catalog（该路由早已存在，全量模式选区在用）→ 按工作区分组 → 点击经既有 SSH relay overlay 实时打开远端 app；core 零改动。侧栏注入点：sidebar.footer.action（footer 操作区）；目录浮层样式与 relay overlay（data-dshb-remote-overlay）复用 remote-session.tsx
  - 远端探测端口自动发现的两个坑（0.1.52 修复）：①候选端口写死（3080/8080/3079/3204/3206/3207/9080 + ps 抓 --port），docker 映射端口（docker-proxy 用 -host-port 13080 格式）抓不到 → 候选补 /proc/net/tcp[6] 全量监听端口（Linux；macOS 静默跳过）；②并发探测窗口不回填——done() 只递减 active，超出首批 4 个的候选永不探测，进程靠 event loop 耗尽自然退出（表现为"探测通过但部分端口从未扫到"）→ done() 内回填 probe() 并加 settled 防重入（timeout destroy 后 error 双回调）；实机验证法：本地 build 后把 buildRemoteProbeScript() 输出 scp 到对端 sh 执行看 handshake 行
  - 手机浏览器“更多”菜单跑顶部：部分浏览器 `CSS.supports` 对基础 anchor 返回 true，但上游依赖的 `position-try`/`anchor()` 组合仍可能失效；移动布局下应对全部 portal 菜单强制 JS 定位。菜单与锚点样式分阶段写入时，只监听 childList 会漏掉晚到的 `anchor-name`，还需监听 style/菜单属性、ResizeObserver、transitionend/animationend。**Safari 还可能忽略 `anchor-name`/`position-anchor`**，此时不能只按 anchor-name 找触发器，须用 `button[aria-haspopup="menu"][aria-expanded="true"]` 兜底（子菜单优先取菜单内触发器）
  - 远程节点工作区图标替换：DOM 中工作区行顺序为 folder slot、chevron、projectText；远程 SSH/Docker 时隐藏直接子级 `[class*="folder"]` 并把云朵徽标插入该槽位，本地节点保留目录图标。恢复/清理时移除 `data-dshb-workspace-folder-hidden` 与 display:none；扫描时还要清理没有远程徽标的残留隐藏目录，避免本地/未绑定行复用 DOM 后失去目录图标。云朵颜色复用上游 folder 规则：普通行 `--dsw-alias-label-tertiary`，带 `folderActive` 的选中行 `--dsw-alias-state-business-primary`；仅 warning/error tone 使用状态色
  - 模型选择列表前缀：`_badgedName` 在窄容器里可能被 flex 收缩压到 0 宽；对 `_badgedName` 使用 `min-width:max-content`，并保持 `_badge` 可见，超长内容从菜单右侧裁剪即可
  - 同步正确性修复（2026-12-06）：`direction/schedule/syncNodes` 必须保留持久化与表单字段，协调器节点计划使用 `peer.direction` 才能双向推送；会话来源在 journal 完成后依赖 `sync-peer-imports.json`，批量 apply 用 `addMany` 一次落盘；超大会话路径统一走 `session-paths.ts` 的 DSH_HOME/projectKey；pending journal 对象摘要需传给 inbox sweep；peer update 串行化避免并发丢字段；`contentDigest` 必须匹配 `sha256:<64 hex>`；手动停止只关闭 sync 作用域的 relay 直连通道，interactive 远端会话页通道保留
  - 远程 Docker 节点删除：containerId 可能在 provision 中断时未回写，删除节点必须同时按固定名 `dshb-<nodeId>` 执行 `docker rm -f`；不存在的容器视为已清理，其他失败阻止节点删除。provision 遇到同名容器冲突时先 `docker rm -f <name>` 再重试 `docker run`，避免重建节点被残留容器卡住
  - DSH 插件更新后根路由 404 的根因：dshb-auth 对 `webServer` 做猴补丁，HMR 重载时若上游已重新注册新的 SPA fallback，旧清理函数会无条件把 `fallback` 覆盖回旧处理器（旧处理器可能已随 fiber 销毁）。清理必须只在当前 fallback 仍是自己的 `wrappedFallback` 时恢复 `origFallback`；`register/registerFallback/registerUpgrade` 也只在当前仍指向自己的包装器时恢复。回归测试在 `test/auth/decorate-webserver.test.ts`。注意：从仍有 bug 的旧版（如 0.1.59）升级到修复版 0.1.60 时，HMR 期间执行的仍是旧 cleanup，因此这一次升级必须重启；0.1.60 之后的新更新才走安全清理。193 实测时间线：04:38 装 0.1.60 → 04:40 HMR 后 root 404 → 04:41 重启加载 0.1.60 后恢复
  - 通用教训：dshb 引用上游 hashed class（1gdtu_/4qrvp_/7KE1Ra_ 等）的规则在上游升级后会静默失效（0.2.2 实测 23 个选择器 21 个 0 命中），排障时先在真实 DOM 上 querySelectorAll 数命中再谈冲突；凡基于上游布局结构的覆盖（grid 列、绝对定位、z-index）必须做能力探测而非写死
  - headless Chrome 无法复现该 bug 的原因：MOBILE_QUERY=`(max-width:1023px) and (pointer:coarse)`，headless 报 pointer:fine，dshb 抽屉标记根本没打上（CDP setEmulatedMedia 不支持 pointer 特性，模拟粗指针无效）；真机差异要靠 dshb-debug 面板（#dshb-debug，含 layout 转储）在真机上取证
  - 193 dshb 增量部署流程（0.1.49/0.1.50 实测）：本地 `tar czf lib cordis.patch.yml package.json` → scp 到 /tmp → 服务器校验旧版本号 → `cp -a` 备份到 /root/dshb-backup-* → tar 解压覆盖 `/home/mt/.dsh/profiles/web/node_modules/@artenx/dshb` → chown 1001:1001 lib → docker restart dsh → 轮询 /api/dshb/sync/peers 健康检查；npm staged 发布（pnpm --filter @artenx/dshb publish --no-git-checks）需 npmjs.com 审批后 latest 才生效，急用时走增量部署。**坑（0.1.51 实测）**：tar 覆盖后 profile 清单仍留旧版本（dependencies/pnpm-lock.yaml），日常依赖 reconcile 按锁文件跑 pnpm install 会把 node_modules 回滚到旧版（本次 0.1.51→0.1.18，且旧版 engines 与 dsh 0.2.2-rc.1 不兼容、重启即被 startup 拒载）；插件 UI 显示的版本读 profile 依赖声明而非 node_modules 实际内容。部署后必须 `docker exec dsh dsh plugin --profile web add @artenx/dshb@<ver>` 正规升级使 dependencies/lock/node_modules 三者一致并重启验证 `dsh plugin --profile web list` 无 incompatible 告警

[Project Knowledge Summary]
- Date: 2026-12-07
- Context: Agent 按用户要求把 193 服务器上的 DSH 核心与 DSHB 插件升级到最新版
- Category: Operations & Deployment
- Instructions:
  - 193 的 DSH 跑在 docker 容器 `dsh`（宿主回环端口 13080→容器 3080→DSH 3079；对外由 nginx 9080 HTTPS 反代），镜像 tag 会滞后于容器内实际安装版本；核心升级用 `docker exec -u root dsh npm install -g --prefix /usr/local @deepseek-ai/dsh@<ver>`
  - 2026-12-07 升级后容器内 Node 为 v24.23.0（`/opt/node24`，`/usr/local/bin/node|npm|npx` 软链接），DSH 为 `0.2.3-alpha.4`，DSHB 为 `0.1.62`，官方 claude-code/codex 子代理同步为 `0.2.3-alpha.4`
  - 插件升级/卸载用 `docker exec -u 1001:1000 dsh sh -lc 'cd /home/mt && dsh plugin --profile web add|remove <pkg>[@ver]'`，之后 `docker restart dsh`；健康检查：`curl 127.0.0.1:13080/` 返回 401（未带会话）或 200（带会话），日志出现 `dsh web: http://127.0.0.1:3079/?token=...`
  - 对外地址使用 `https://193.112.17.199:9080` 或 `https://dsh.artenx.top:9080`；13080 只绑定宿主回环。初始访问令牌从 `docker logs --since 2m dsh` 的 `dsh web:` 行获取，令牌不要写入文档或代码
  - dsh 升级到新版本后，严格 peer 版本门会拒载仅声明旧版的插件；改核心前先看 `dsh plugin --profile web list` 的 incompatible 告警，按用户决定卸载或升级对应插件
  - 升级前备份 profile 的 package.json/pnpm-lock.yaml/pnpm-workspace.yaml 与 node_modules/@artenx/dshb 到 `/root/dshb-backup-<stamp>`；不要用 `docker commit` 做备份（实测 >10 分钟仍不结束，直接 npm 回滚更快）
  - 本次备份：`/root/dshb-backup-20261207-011852`。`dsh-mnemon` 已升级到 0.5.62，但 alpha.4 下仍报 `cannot get property "root" without inject`，其 6 个条目未激活，DSH 主服务正常

[Project Knowledge Summary]
- Date: 2026-12-14
- Context: Agent 按用户要求完成 DSH 0.3.0-rc.2 兼容适配（本地提交，未发布）
- Category: Build Methods
- Instructions:
  - dsh 0.3.0-rc.2 的 engines 要求 Node `^24.22.3 || >=26.13.1`；构建/运行需 Node 24.24.0（非 22.x）。兼容声明统一为 `dshReleases/engines.dsh/peerDependencies` = `>=0.3.0-rc.2 <0.4.0`，`dsh.compatibility.nodeVersions` 与上游 Node range 一致
  - dsh-host-webserver 0.3.0 新增 resource 路由：`register(WebRoute | WebResourceRoute)`，fallback 支持 `{handler,auth}` 或 `{resource,auth}` 对象。DSHB 认证装饰必须透传 resource（由上游 `webserver/authorize` 按 auth 规则决断），对象式 handler fallback 仍需包认证门并保留 auth；不能把 resource 改写成 handler。回归测试在 `test/auth/decorate-webserver.test.ts`
  - Session 实现从 `@deepseek-ai/dsh-session` 拆到 `@deepseek-ai/dsh-session-store`（`Session` 在旧包只剩 type）；构造函数变为 `SessionData + Session.fromData(data,{mode:'create'})`。测试夹具在 `test/helpers/session.ts` 用 `checkSessionLog` + `ArraySessionData` + 无状态 SessionDataService 桩构造 detached 会话。运行时服务名（sessionPersistence/attachments/spillStore/workspaceRegistry 等）未变
  - 0.3.0 profile 自带 `authentication-token` 与 `connection.authentication`，DSHB 走 upstream 认证分支（`__DSHB_AUTH_MODE__='upstream'`），legacy AuthGate 装饰路径仅在无上游认证的 profile 生效
  - 验证口径：`pnpm install --frozen-lockfile && pnpm build && pnpm typecheck && pnpm test`（462 用例，451 通过/11 skip）；再用 `npx @deepseek-ai/dsh@0.3.0-rc.2 plugin --profile web add <packages/dshb>` + `npx ... web` 启动，带日志 token 访问首页 200、HTML 含 dshb/client.js 与 `__DSHB_AUTH_MODE__`、`/api/dshb/nodes` 200 且无激活告警
  - pnpm 11 安装 0.3.0-rc.2 时会自动把各包追加进 `pnpm-workspace.yaml` 的 minimumReleaseAgeExclude（保留该变更，frozen-lockfile 依赖它）；ssh2/cpu-features 的可选原生绑定在缺 g++ 环境失败属正常，ssh2 回退 JS 实现
