# 本机部署与开发

命令均在仓库根目录执行。已有数据请先看[升级与恢复](#升级与恢复)，演示版启动时会自动迁移。

两个环境的账号和数据独立。账号后缀为 `@flowpilot.test`，运营用 `operator-a` 或 `operator-d`，审批用 `approver-b` 或 `approver-c`，管理员用 `admin`。重新初始化只补缺失账号，不重置密码或恢复权限。

## 本机演示

需要 Docker Engine、Compose v2.20 及以上、Bash 和 curl。首次构建需联网。演示版忽略开发用的 `.env`，禁用外部模型。仅 Nginx 对本机开放端口，数据库关闭 TCP，信任共享套接字上的连接，限单机单用户演示。

```bash
bash delivery/local.sh start
bash delivery/local.sh status
```

确认 `ready` 为 `true` 后，首次运行 `bash delivery/local.sh seed`，按提示设置至少 12 位的专用测试口令。打开[演示版登录页](http://127.0.0.1:58179/)。启动失败时运行 `docker compose --env-file /dev/null -p flowpilot-portfolio -f delivery/compose.yaml ps -a` 查看各服务状态。

用 `bash delivery/local.sh stop` 停机并保留卷。API 重启时更换签名密钥，需重新登录。

## 本地开发

需要 Node.js 24 及以上、pnpm 11.4.0 和 Docker Compose。新环境依次执行以下命令。

```bash
pnpm install --frozen-lockfile
pnpm env:local
pnpm infra:up
pnpm db:migrate
pnpm db:seed
pnpm dev
```

打开[开发版登录页](http://127.0.0.1:5187/)，另开终端运行 `pnpm demo:password` 查看初始口令。不要分享终端输出或提交 `.env`。`pnpm env:local` 只在文件不存在时创建配置。重新生成配置不会更改已有数据库卷的密码。

Vite 将 `/api` 转发到本机 4187 端口。若[健康检查](http://127.0.0.1:5187/api/health)返回 503，检查 PostgreSQL（15437）、Redis（16387）和 Worker 心跳。网页支持热更新，修改服务端或共享包后另开终端运行 `pnpm build`。按 Ctrl+C 停止开发进程，运行 `pnpm infra:stop` 停止数据库和 Redis 并保留卷。

**开发模型配置**　在根目录 `.env` 配置 `DEEPSEEK_API_KEY` 和北京地域的 `DASHSCOPE_API_KEY`，运行 `pnpm dev` 即可为 API 和 Worker 同时启用 DeepSeek 对话与百炼检索。只配置一把密钥时仅自动启用对应服务，没有密钥也能启动工作台。显式设置的 `FLOWPILOT_AI_PROVIDER` 和 `FLOWPILOT_RETRIEVAL_PROVIDER` 优先。要关闭两项服务，可运行 `FLOWPILOT_AI_PROVIDER=off FLOWPILOT_RETRIEVAL_PROVIDER=off pnpm dev`。

启动前请检查待执行任务和待索引文档。云端调用可能外发数据并计费，只使用获准的合成数据。启用百炼后，知识库上传表单默认使用百炼向量索引与重排，可改选「仅在本机索引」。已有本地文档不会自动上传。

管理员从工作台顶部「知识库」上传文档并设置可见范围，运营人员可以查看有权访问的文档和索引状态。未启用对话模型时仍可管理文档。启用后，在流程编辑器的 Copilot 直接提问，模型会判断是否查询知识库，查到依据后可点击「出处」核对原文。

## 升级与恢复

**先备份。** 迁移 `1797292814000` 删除旧临时体验会话、回执和关联仿真，保留独立活动数据。撤销此迁移只能重建空表，旧进度需从备份恢复。

1. 停止旧版 Web、API 和 Worker，再停数据库与 Redis。保留原代码和镜像，成套冷备份下表中的卷。不要使用 `down -v`。
2. 在独立 Docker 环境还原备份副本，先验证升级。只复制仓库仍会用到同名项目的原卷。演示版用 `bash delivery/local.sh start` 自动迁移并配置知识表空间。开发版更新依赖后依次执行 `pnpm infra:up`、`pnpm db:migrate`、`pnpm dev`。
3. 确保三个应用版本一致，核对就绪状态、登录、历史报告、知识文档和权益流水后再切换。失败时停止新版，恢复原版本、配置和配套卷，重启并复查。

| Compose 项目 | 需要保留的内容 |
| --- | --- |
| 演示版 `flowpilot-portfolio` | 数据库 `data`、知识表空间 `documents`、队列 `queue` |
| 开发版 `flowpilot` | `pg_data`、`redis_data`，另行保管原 `.env` |

仅对已备份的本机开发库使用 `CONFIRM_REVERT=flowpilot pnpm db:revert` 撤回最后一步迁移。

旧版会员分层活动不会随模板更新。请复核等级判断前是否已排除非会员，修改后重新预检、保存、送审和发布。

## 验证与录制

开发依赖启动后运行 `pnpm typecheck`、`pnpm test`、`pnpm test:integration` 和 `pnpm test:browser`。首次浏览器测试前运行 `pnpm exec playwright install chromium`，或用 `CHROMIUM_PATH` 指定本机 Chromium。集成与浏览器测试使用临时数据库。审批和 Copilot 的专项测试另按 [CI 工作流](../.github/workflows/quality.yml)中的隔离环境及分组运行。

- 运行 `pnpm build` 后执行 `node delivery/verify.mjs`，使用独立 Compose 项目和本机 58180 端口验证空库部署、重启和逻辑恢复。脚本结束时清理本次项目和卷。该检查无法验证已有备份或跨版本回退。
- 重新录制演示时，先构建并启动开发版数据库和 Redis，安装 Playwright 的 Chromium 和 FFmpeg 组件，确保终端可调用 `ffmpeg`。运行 `node --env-file=.env scripts/record-demo.mjs`，从终端输出获取临时视频路径。
