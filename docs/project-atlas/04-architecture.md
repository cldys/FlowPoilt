# 04 系统架构图

[总览](README.md) · [上一份](03-flows.md) · [下一份](05-dependencies.md)

**为什么仿真可以瞬间走完三天，测试运行却可能一直显示等待？** 两条路径用同一套节点规则。仿真由 API 在请求内推进虚拟时间，测试运行和发布后的演示事件则由独立 Worker 按数据库时间推进。判断问题在哪一层，先看入口和时钟，再看结果写到了哪里。

## 一次请求会经过哪些进程

图中实线是本地业务路径，虚线是按配置启用的模型或检索请求。API 和 Worker 各自连接数据库及 Redis。仿真引擎和单步引擎都作为库加载，无需另起服务。

```mermaid
flowchart TB
    PC["PC 浏览器 · React"]
    Proxy["开发用 Vite，演示用 Nginx"]
    PC -->|"页面、JSON、事件流"| Proxy
    Proxy -->|"/api"| API["NestJS API"]
    API -->|"虚拟时间"| Sim["进程内仿真引擎"]
    API -->|"业务读写"| PG[("PostgreSQL + pgvector")]
    API -->|"限流与心跳检查"| R[("Redis")]
    W["NestJS Worker"] -->|"认领与推进"| PG
    W -->|"BullMQ 与心跳"| R
    API -.->|"编排与预审"| L["本机网关或 DeepSeek"]
    W -.->|"分类与文案"| L
    API -.->|"检索与重排"| D["百炼"]
    W -.->|"文档索引"| D
```

从 [Web 入口](../../apps/web/src/main.tsx)、[API 模块](../../apps/api/src/app.ts) 和 [Worker 入口](../../apps/worker/src/main.ts) 可以核对三个进程的职责。需要展示版图形时可直接打开[系统总图](../architecture/01-system.svg)和[应用视图](../architecture/03-application.svg)。[原图集](../architecture/README.md)记录的是 2026 年 12 月 16 日的实现，下文补充了此后加入的工作台续期和跨场景编排等行为。

### 浏览器能看到的三种连接

| 连接 | 发起方和服务端 | 从连接里能判断什么 |
| --- | --- | --- |
| 普通 JSON 请求 | [api()](../../apps/web/src/api.ts) → [createApp](../../apps/api/src/bootstrap.ts) → 对应控制器 | API 统一使用 `/api` 前缀。除 GET、HEAD 外需带 `X-FlowPilot: web`。用户权限由 [SessionGuard](../../apps/api/src/auth.ts) 查数据库，场景还支持[访客身份](../../apps/api/src/scenarios/controller.ts) |
| 执行进度 | [runs.tsx](../../apps/web/src/runs.tsx) 的 EventSource → [RecordsController.events](../../apps/api/src/records.ts) | GET 按序号读取 `execution_events`，每批重查会话与权限。重连带 `after` 或 `Last-Event-ID`，页面再取详情。关闭页面后 Worker 仍能继续执行 |
| 助手回复 | [editor/copilot.tsx](../../apps/web/src/editor/copilot.tsx) 的 fetch → [copilot.ts](../../apps/api/src/copilot.ts) | POST 提交本轮画布和指令，按 SSE 帧读工具进度、文字和提案。停止接收无法撤回已发生的模型调用。确认提案、保存草稿和重新仿真分别触发 |

浏览器的请求频率也不能代表用户仍在操作。工作台[收集真实前台交互](../../apps/web/src/session-activity.ts)，通过 `POST /api/auth/activity` 更新两小时空闲期限。[身份轮询](../../tests/auth.integration.mjs)与[执行事件流](../../apps/api/src/records.ts)都不会续期。场景副本另外按 [`touched` 的 24 小时窗口](../../packages/database/src/scenes.ts)判断有效性。

## 同一个流程有四种走法

| 入口 | 固定的输入 | 时间和状态 | 可观察的结果 |
| --- | --- | --- | --- |
| [场景体验](../../apps/api/src/scenarios/run.ts) | 个人副本、当前代次、种子数据和事件 | API 按虚拟时钟推进，每轮重建沙箱 | `simulation_runs` 按 `scene_id` 和 `generation` 关联。S05 的预置纠错可离线复测 |
| [工作台仿真](../../apps/api/src/simulations.ts) | 当前有效画布，可包含尚未保存的编辑 | 同样由 API 推进，支持单步与续跑 | `simulation_runs` 关联 `workflow_id`，保存定义快照和逐项断言。新一轮不沿用旧一轮库存 |
| [自动化测试接口](../../apps/api/src/runtime.ts) | 本人活动上明确指定的已保存修订和模拟事件 | Worker 按到期时间推进 | 创建持久化执行，动作写入个人演示账本 |
| [发布后的事件](../../packages/database/src/runtime/start.ts) | 新事件由服务端解析活动的发布指针，重复事件沿用原执行绑定的修订 | 同一条 Worker 路径 | 与测试运行共用演示数据。同一活动的库存和限领记录可能已经被之前的测试消耗 |

例如，仿真中 O03 领到券，而发布后同一人显示“已领取”，应比对流程修订、券模板、限领周期及以前的测试流水。一次新的仿真不会清空 `demo_actions`。发布只改变后续事件选用的版本，发送事件才会启动执行。详见[审批与回放](../approval-release.md)及[账本实现](../../packages/database/src/runtime/ledger.ts)。

## 为什么队列可能重复投递，发券仍只记一次

```mermaid
sequenceDiagram
    participant A as API
    participant P as PostgreSQL
    participant W as Worker
    participant Q as Redis 与 BullMQ
    A->>P: 事务中插入 executions
    P->>P: 触发器同时写 execution_outbox
    P-->>A: 提交后返回执行标识
    W->>P: 领取到期且无有效租约的行
    P-->>W: 执行标识与执行版本
    W->>Q: 按标识和版本投递 step
    Q-->>W: 消费任务
    W->>P: 按标识、版本、状态、时间加锁复核
    alt 当前版本且可执行
        W->>P: 记录节点、动作回执和事件，更新执行版本
        P->>P: 关闭旧投递，按需创建下一条
    else 旧版本或已取消
        P-->>W: 没有可推进的行
    end
```

1. **待办随业务提交。** [数据库触发器 `execution_step`](../../packages/database/src/migrations/1797292804000-runtime-outbox.ts) 在插入或更新执行版本时工作。只有 `READY`、`WAITING`、`RETRYING` 会生成新的待投递行。这里的 `version` 是执行进度，流程快照另用 `revision` 标识。
2. **入队后仍可补投。** [claimDeliveries](../../packages/database/src/runtime/outbox.ts) 每批最多认领 50 条，租约 5 秒。[runtimeQueue](../../apps/worker/src/runtime.ts) 轮询并在任务完成后再查。若提交后、入队前或消费时中断，未完成的行在租约到期后仍可被领取。
3. **业务写入再次防重。** [advanceExecution](../../packages/database/src/runtime/advance.ts) 锁定符合条件的执行，旧版本无法再次推进。[applyAction](../../packages/database/src/runtime/ledger.ts) 还会按执行与节点复用动作回执，并对同一活动和券模板的库存行加锁。前者处理同一动作重试，后者处理不同订单争抢同一份库存。可对照[补投测试](../../tests/outbox.integration.mjs)和[并发测试](../../tests/runtime.integration.mjs)。

这套保证只覆盖项目中的模拟业务写入。发券、积分和短信都留在本地演示账本。可选的真实模型服务拥有独立的请求与计费边界。

## 哪些操作会离开本机

- **编排与预审。** [模型入口](../../packages/database/src/model.ts) 支持关闭、本机兼容网关或 DeepSeek。使用模型时，[编排](../../apps/api/src/copilot-graph.ts)和[通用预审](../../apps/api/src/review.ts)可以处理非模板画布。API 校验结构及修改依据，用户预览后决定是否应用。工作台仿真、历史回放与 [S05 预置建议](../../apps/api/src/scenarios/correction.ts)均不需要模型。
- **持久化执行。** Worker 可在[分类和文案节点](../../packages/database/src/runtime/ai.ts)调用已配置的模型，未配置时走预置输出。启用模型后，失败会进入重试或失败状态。可从[调用记录与数据范围](../copilot.md)确认请求来源。
- **知识检索。** [上传与权限](../../apps/api/src/knowledge.ts)区分可读范围和外发授权。[Worker 直接从数据库领取待索引文档](../../packages/database/src/knowledge.ts)，与执行队列分开。启用[百炼](../../packages/database/src/dashscope.ts)后，授权文档可用云端向量。存在可见、已就绪的云端文档时，查询文本可送去向量化，仅授权组候选参与云端重排。启用 DeepSeek 且首条证据有重排分数时，助手可从云端候选中选择原句。参见[检索图](../architecture/05-rag.svg)与[隔离测试](../../tests/copilot/retrieval.test.mjs)。

## 部署与排查

| 环境差异 | 本地开发 | 本机作品演示 |
| --- | --- | --- |
| 入口 | [Vite](../../apps/web/vite.config.ts) 默认 `127.0.0.1:5187`，代理到本机 `4187` | [Nginx](../../delivery/nginx.conf) 默认经 `127.0.0.1:58179` 对外提供页面，反代容器内 API，关闭代理缓冲 |
| 进程与存储 | 宿主机跑三个应用。[根 Compose](../../compose.yaml) 提供 PostgreSQL 17 + pgvector、Redis，回环端口分别为 `15437`、`16387` | [演示 Compose](../../delivery/compose.yaml) 独立网络和卷。数据库通过共享套接字通信。迁移、知识表空间调整完成且 Redis 就绪后，依次等待 Worker、API 和 Web 就绪 |
| 配置与恢复 | [开发指南](../local-development.md)说明本地环境、迁移和种子。模型按需配置 | [boot.cjs](../../delivery/boot.cjs) 关闭模型与云端检索。API 重启更换签名材料，需重新登录。数据库 `data` 与知识表空间 `documents` 卷配套保留，详见[恢复说明](../../delivery/README.md)和[部署图](../architecture/06-deployment.svg) |

排查时可从当前入口访问 `GET /api/health`。[Services.health](../../apps/api/src/services.ts) 分别查 PostgreSQL、Redis 和 Redis 中按库命名的 Worker 心跳，任一不通过时 [API 返回 503](../../apps/api/src/app.ts)。[Worker 的 pulse](../../apps/worker/src/main.ts) 正常结束后约 3 秒再检查，心跳有效期 10 秒。Redis 异常也可能同时让 Worker 检查失败。

若 `ready` 为真，仍需按症状缩小范围。执行等待先核对 `available_at`、版本和投递租约。文档长期待处理则看 `knowledge_docs.status`、外发标记和 Worker 检索配置。助手无进度则检查当前请求的事件流及代理缓冲。健康探针不覆盖模型可用性、每条任务的完成情况或业务断言。

要继续定位某一次用户操作，请读[核心代码调用链](07-traces.md)。
