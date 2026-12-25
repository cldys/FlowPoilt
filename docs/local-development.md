# 本地开发

使用 Node.js 24 或更新版本、pnpm 11.4.0 和 Docker Compose。所有开发端口仅监听本机。

```sh
pnpm install --frozen-lockfile
pnpm env:local
pnpm infra:up
pnpm db:migrate
pnpm db:seed
pnpm typecheck
pnpm test
pnpm test:integration
pnpm dev
```

`pnpm env:local` 只在首次创建 .env 时生成随机值。不要提交或分享 .env。已有数据库卷会保留第一次初始化的密码。

浏览器打开 http://127.0.0.1:5187 。未登录时直接显示登录页，登录后按权限进入工作台。Vite 将 /api 转发到 4187。PostgreSQL 在 15437，Redis 在 16387。API 在 /api/health 返回数据库、缓存和 Worker 的健康状态。Worker 每 3 秒检测一次，Redis 心跳 10 秒过期。任一依赖异常时 API 返回 503。

按 Ctrl+C 停止应用开发进程。`pnpm infra:stop` 仅停止当前 Compose 项目的基础设施，保留开发数据。

## 升级已有环境

升级前停止旧版 Web、API 和 Worker，备份数据库后运行 `pnpm db:migrate`，再启动同版本服务。迁移 1797292814000 清除旧的临时体验会话、回执和附属仿真。已独立保存的业务草稿、活动的仿真报告、审批及发布历史保留。回退迁移只能重建空结构，需要旧进度时一并还原备份。

旧版会员分层流程不会随模板升级而自动改写。请按[编辑器说明](editor.md)复核会员判断，重新验证后再送审发布。

## 账号和数据

本地测试账号后缀统一为 `@flowpilot.test`。运营用 `operator-a` 和 `operator-d`，审批用 `approver-b` 和 `approver-c`，管理员用 `admin`。首次初始化使用本机 .env 中的 DEMO_PASSWORD。重复运行种子只补缺失账号，不会恢复被撤销的权限或更改已有密码。

集成测试在本机 15437 端口的项目容器创建随机命名的临时测试库，测试结束仅移除该临时库。它不会清空正在使用的开发库。迁移回退会删除对应表及其数据。仅对已做备份的本地库使用 `CONFIRM_REVERT=flowpilot pnpm db:revert` 撤回最后一步。需要恢复数据时再导入对应备份。

在项目根目录运行 `pnpm demo:password` 可在本机终端读取初始演示密码。不要把终端输出发到聊天、日志或代码库。

工作台默认连续空闲 2 小时后需要重新登录，持续操作时没有累计登录时长上限。点击、键盘输入、滚动和拖动画布均可续期，连续操作会合并上报。单纯保持页面打开、自动刷新、身份轮询和健康检查不会续期。

已登录的页面通过 `POST /api/auth/activity` 上报操作，不发送输入内容。服务端按收到操作的时间更新当前会话，并重新签发有效期为 7200 秒的登录凭证和 HttpOnly Cookie。退出时服务器同步撤销会话，过期、撤销或账号停用后不能续期。访问写接口需要 X-FlowPilot 请求头，值为 web。所有 API 由同源页面调用。

## 私有草稿与操作记录

以运营甲登录，选择一个营销示例或新建空白草稿，保存后刷新。可按名称或规则搜索，再次修改会增加修订号。两个页面修改同一版本时，后保存者可以另存副本。运营丁无法看到甲的私有资源。甲在工作台提交审批后，审批人从「待我审批」点「去审批」，在审批中心复核对应快照，不能打开他人草稿。管理员可同时看到本人活动和他人的审批任务。详见[审批与演示发布](approval-release.md)。

- 工作台右上角点头像 →「操作记录」，仍可从 `/#/activity` 直达。`GET /api/me/activity` 返回本人最近 50 条审计事件。
- 要追溯某一活动，点活动名称，展开「操作时间线」。可查看[本人活动各版本的审批和发布记录](approval-release.md#追溯活动操作)。
- `GET /api/workflows` 和 `GET /api/workflows/{id}` 返回本人可访问的草稿。
- `POST /api/workflows` 接受 title、brief 和可选的 document，服务端从会话确定归属。
- `PUT /api/workflows/{id}/draft` 额外要求 baseRevision。过期修订返回 409。业务更新与审计写入同一事务。

画布协议、修订与回退见[流程编辑器指南](editor.md)。发布前在画布工具栏选择「仿真预检」，使用当前画布的副本、独立账本和虚拟时钟核对业务规则。详见[仿真沙箱与逐单预检](simulation.md)。

活动[审批并发布](approval-release.md)后，在[执行中心](http://127.0.0.1:5187/#/executions)发送演示事件，查看执行轨迹、回放历史或恢复失败实例。自动化测试仍可通过接口运行已保存修订，详见[运行时开发与验收](runtime.md)。

## 浏览器回归

本机有可用 Chromium 时可用 `CHROMIUM_PATH` 指定可执行文件。否则在首次运行前执行 `pnpm exec playwright install chromium`。确保 Compose 依赖已就绪，执行 `pnpm test:browser`。测试在随机本地端口启动接口并加载构建后的工作台。独立的临时数据库和随机口令会与开发账号隔离。

开发时如果修改了服务端 TypeScript 或共享包，重新运行 `pnpm build` 生成新版本，正在监听编译输出的进程会自动重启。Web 页面由 Vite 热更新。
