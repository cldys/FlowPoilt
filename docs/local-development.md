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

浏览器打开 http://127.0.0.1:5187 。Vite 将 /api 转发到 4187。PostgreSQL 在 15437，Redis 在 16387。API 在 /api/health 返回数据库、缓存和 Worker 的健康状态。Worker 每 3 秒检测一次，Redis 心跳 10 秒过期。任一依赖异常时 API 返回 503。

按 Ctrl+C 停止应用开发进程。`pnpm infra:stop` 仅停止当前 Compose 项目的基础设施，保留开发数据。

## 账号和数据

本地测试账号后缀统一为 `@flowpilot.test`。运营用 `operator-a` 和 `operator-d`，审批用 `approver-b` 和 `approver-c`，管理员用 `admin`。首次初始化使用本机 .env 中的 DEMO_PASSWORD。重复运行种子只补缺失账号，不会恢复被撤销的权限或更改已有密码。

集成测试在本机 15437 端口的项目容器创建随机命名的临时测试库，测试结束仅移除该临时库。它不会清空正在使用的开发库。迁移回退会删除对应表及其数据。仅对已做备份的本地库使用 `CONFIRM_REVERT=flowpilot pnpm db:revert` 撤回最后一步。需要恢复数据时再导入对应备份。

在项目根目录运行 `pnpm demo:password` 可在本机终端读取初始演示密码。不要把终端输出发到聊天、日志或代码库。登录会话采用 30 分钟 HttpOnly Cookie，退出时服务器同步撤销会话。访问写接口需要 X-FlowPilot 请求头，值为 web。所有 API 由同源页面调用。
