# 本地作品环境

在仓库根目录执行。需要 Docker Engine、Compose v2.20 以上、Bash，首次构建需取得基础镜像和锁文件中的依赖。演示运行期间无需模型服务。

```bash
bash delivery/local.sh start
bash delivery/local.sh status
```

看到 ready 为 true 后，首次使用请先初始化账号，再访问[登录页](http://127.0.0.1:58179/)。只有 Nginx 绑定本机回环端口。Compose 使用独立项目和卷，忽略工作区环境文件，不挂载宿主机源目录。API 和 Worker 只连内部网络，数据库关闭 TCP 并只信任共享套接字。容器内的进程互相信任，限本机单用户演示。

在仓库根目录运行 `bash delivery/local.sh seed`，按终端提示输入自选的合成测试口令，至少 12 位。首次创建五名演示用户，包括 operator-a@flowpilot.test、approver-b@flowpilot.test 和 admin@flowpilot.test。重新初始化不会覆盖已有账号和角色。避免使用真实口令。以运营账号登录并选择「会员满额礼」，按照[五笔订单演示](../docs/portfolio.md)完成仿真、预审与复测。运行 `bash delivery/local.sh stop` 保留卷，随后可再次 start。API 重启时重新生成内存签名材料，需要重新登录，账号下的历史仍可查。

## 空库复测

已安装 Node 24、pnpm 11.4.0 和 Docker 的开发机可运行以下命令。使用系统已有 Chromium 时可指定 CHROMIUM_PATH 跳过浏览器安装。

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm exec playwright install chromium
node delivery/verify.mjs
```

脚本使用随机独立项目、127.0.0.1 的 58180 端口和临时合成账号，结束时仅清理本次项目和卷。X07 以运营账号登录，从会员满额礼模板完成五笔订单纠错和首轮回放，再验证 A 仿真发给 U03、U04，离线助手返回失败且草稿一致。X08 从空库自动迁移，验证重复初始化、登录、事件流和 O03 单笔发券，整组服务停启后重查历史及流水。最后将逻辑备份在内存中恢复到另一空库，核对执行状态、仿真数和单笔券流水。

## 录制工作台演示

完成本地开发环境的初始化并运行 `pnpm build`，安装 Playwright 的 Chromium 与 FFmpeg 组件，确保终端能调用 `ffmpeg`。启动本地 PostgreSQL 和 Redis 后执行 `node --env-file=.env scripts/record-demo.mjs`。脚本新建隔离测试库和临时账号，启动独立 Worker，禁用外部模型，完成五笔订单纠错并将视频路径打印到终端。录制结束后自动清理测试库。

## 迁移与回退

启动按数据库健康、迁移、知识表迁移到独立表空间、Worker 心跳、API 与网页探针的顺序执行。就绪失败先查 `docker compose --env-file /dev/null -p flowpilot-portfolio -f delivery/compose.yaml ps -a`。数据库和知识卷必须成套保留。Redis 使用 AOF。已有环境升级前停止写入和消费，保留原镜像及整组卷的冷备份。迁移 1797292814000 清理临时体验会话、回执及对应报告，保留独立业务数据。逆迁移只能重建空表，旧体验数据需从备份恢复。在独立项目先恢复并验证，再切换入口。遇到不兼容时停止新项目并恢复原镜像与配套卷。空库逻辑恢复验证不覆盖跨版本回滚或生产灾备。

## 持续集成

[质量工作流](../.github/workflows/quality.yml)按顺序校验提交、OpenSpec、冻结安装、构建、类型、单元、隔离集成和浏览器行为。CI 使用临时服务和合成账号，不加载本地环境文件。真实模型评测入口没有加入通配测试集，需另行授权和限制预算，见[模型评测记录](../docs/model-evaluation.md)。

本地可执行 `node scripts/check-commits.mjs` 检查所有非合并提交，或在命令后传入起止提交 ID 检查增量。脚本按提交时的变更目录检查 Refs 的存在性，并要求触及变更目录的提交引用该变更。是否真正关联、是否使用明确动词等语义仍需评审。`node --test tests/commits.test.mjs` 覆盖标题长度、类型、范围、尾注遗漏、错引和重复引用负例。
