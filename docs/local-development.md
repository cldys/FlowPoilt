# 本地开发

使用 Node.js 24 或更新版本、pnpm 11.4.0 和 Docker Compose。所有开发端口仅监听本机。

```sh
pnpm install --frozen-lockfile
pnpm env:local
pnpm infra:up
pnpm typecheck
pnpm test
pnpm dev
```

`pnpm env:local` 只在首次创建 .env 时生成随机值。不要提交或分享 .env。已有数据库卷会保留第一次初始化的密码。

浏览器打开 http://127.0.0.1:5187 。Vite 将 /api 转发到 4187。PostgreSQL 在 15437，Redis 在 16387。API 在 /api/health 返回数据库、缓存和 Worker 的健康状态。Worker 每 3 秒检测一次，Redis 心跳 10 秒过期。任一依赖异常时 API 返回 503。

按 Ctrl+C 停止应用开发进程。`pnpm infra:stop` 仅停止当前 Compose 项目的基础设施，保留开发数据。
