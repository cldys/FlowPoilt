# 06 数据模型与状态机

[总览](README.md) · [上一份](05-dependencies.md) · [下一份](07-traces.md)

排查一次运行，先问它来自哪个入口。工作台和场景的**仿真**都查 `simulation_runs`，一行包含一轮中许多事件的状态。**测试运行和发布演示**查 `executions`，一次执行绑定一个事件和一份已存修订。两处都出现的 `version` 只在各自记录内有意义。

## 数据存在哪里

按 [createDatabase 注册的迁移](../../packages/database/src/index.ts)中建表语句统计，共 14 个迁移、29 张业务表和 1 个演示视图，不计迁移工具及扩展的内部对象。PostgreSQL 保存业务事实，Redis 与 BullMQ 承接投递。下表每行指向对应的建表或增量约束。

| 范围 | 表名 | 迁移依据 |
| --- | --- | --- |
| 身份、权限和审计 | `users`、`roles`、`permissions`、`user_roles`、`role_permissions`、`auth_sessions`、`audit_events` | [工作台访问](../../packages/database/src/migrations/1797292800000-workspace-access.ts) |
| 活动与快照 | `workflows`、`workflow_versions` | [个人活动](../../packages/database/src/migrations/1797292801000-private-workflows.ts) · [版本](../../packages/database/src/migrations/1797292802000-workflow-versions.ts) |
| 送审与发布 | `approvals`、`releases` | [审批](../../packages/database/src/migrations/1797292810000-approvals.ts) · [发布指针及执行来源](../../packages/database/src/migrations/1797292811000-releases.ts) |
| 持久化执行 | `executions`、`execution_events`、`node_executions`、`execution_outbox` | [运行时](../../packages/database/src/migrations/1797292803000-runtime.ts) · [待投递记录与触发器](../../packages/database/src/migrations/1797292804000-runtime-outbox.ts) |
| 模拟账本 | `demo_customers`、`demo_orders`、`demo_inventory`、`demo_actions` | [运行时迁移](../../packages/database/src/migrations/1797292803000-runtime.ts)另建初始客户视图 `demo_profiles` |
| 仿真与体验 | `simulation_runs`、`scenario_sessions`、`scenario_receipts` | [轮次](../../packages/database/src/migrations/1797292805000-simulation-runs.ts) · [断言](../../packages/database/src/migrations/1797292806000-simulation-checks.ts) · [场景及归属约束](../../packages/database/src/migrations/1797292813000-scenes.ts) |
| 助手与运行时模型 | `ai_sessions`、`ai_messages`、`ai_tools`、`ai_calls` | [会话与调用](../../packages/database/src/migrations/1797292807000-copilot.ts) · [提案与决定](../../packages/database/src/migrations/1797292808000-proposals.ts) |
| 知识与检索 | `knowledge_docs`、`knowledge_chunks`、`knowledge_calls` | [文档与分段](../../packages/database/src/migrations/1797292809000-knowledge.ts) · [云端检索](../../packages/database/src/migrations/1797292812000-retrieval.ts) |

### 一条执行如何追到送审快照

图只列主路径。连线从被引用表指向引用表。每条执行都引用一个修订，仅当执行来源为发布时才额外引用发布记录。仿真行在两种归属中恰选其一。

```mermaid
erDiagram
    users ||--o{ workflows : owns
    workflows ||--o{ workflow_versions : contains
    workflow_versions ||--o| approvals : submitted
    approvals ||--o| releases : approved
    workflow_versions ||--o{ executions : fixed_revision
    releases |o--o{ executions : published_source
    executions ||--o{ execution_events : timeline
    executions ||--o{ node_executions : attempts
    executions ||--o{ execution_outbox : schedules
    executions ||--o{ demo_actions : receipts
    workflows |o--o{ simulation_runs : workspace
    scenario_sessions |o--o{ simulation_runs : scene_generation
    scenario_sessions ||--o{ scenario_receipts : commands
```

跨表查询要带上所属对象。修订的键为 `(workflow_id, revision)`，第 2 版只有放在具体活动下才唯一。同理，客户用 `(owner_id, user_id)`，订单用 `(owner_id, order_id)`。演示库存则按 `(workflow_id, template)` 管理。无关活动可以有同名券，库存互相独立。

## 最新修订、生效修订和执行进度

| 字段 | 何时变化 | 用来回答什么问题 |
| --- | --- | --- |
| `workflows.revision` | 新建为 1，保存、从发布历史恢复时递增 | 工作台当前展示哪版 |
| `workflows.published_revision` | 首次发布前为空，随后只向更高的获批修订移动 | 新演示事件应选哪版 |
| `executions.revision` | 创建时固定，等待、重试、恢复均保留 | 这次运行实际读取哪份图 |
| `executions.published_revision` | 测试为空，发布来源等于本行 `revision` | 能否追到具体发布记录 |
| `executions.version` | 从 0 起，每次节点推进或用户取消、恢复时递增 | 迟到的任务还有没有资格执行 |
| `simulation_runs.version` | 从 0 起，推进仿真状态时递增 | 工作台是否拿着过期进度 |
| `scenario_sessions.generation`、`revision`、`run_id` | 分别标识重置代次、会话修改进度、当前轮次 | 眼前操作是否还针对这份体验 |

### 一份修订能走到哪里

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> PENDING : 所有者提交当前修订
    PENDING --> REJECTED : 他人驳回并给出理由
    PENDING --> APPROVED : 他人通过
    APPROVED --> PUBLISHED : 所有者发布该修订
```

图中只有 `PENDING`、`REJECTED`、`APPROVED` 写入 `approvals.status`。工作台请求 `includeStatus=1` 时，[WorkflowController.list](../../apps/api/src/workflows.ts) 优先判断最新修订是否等于生效指针，是则显示 `PUBLISHED`。否则读取该修订的审批状态，没有申请则显示 `DRAFT`。已驳回或已发布后再修改，产生另一份从草稿开始的新修订。旧申请、旧发布记录仍可追溯。

| 写入 | 如何保持一致 | 发生冲突时 |
| --- | --- | --- |
| [保存](../../apps/api/src/workflows.ts) | 在同一事务中按所有者和 `baseRevision` 更新活动、追加完整快照、写审计。只改元数据时继承上一版定义、布局与视口 | 旧版本返回 409，重新加载核对后再改。[草稿并发测试](../../tests/workflows.integration.mjs) |
| [送审](../../apps/api/src/approvals.ts) | 锁定最新活动及快照，检查图，每个修订只允许一条申请。触发器阻止原地更新已送审快照 | 旧版或重复提交返回 409。驳回后保留旧意见，保存新修订再提交 |
| [决定](../../apps/api/src/approvals.ts) | 事务内再次检查并锁定权限关联，条件更新仅接受他人的待审申请。数据库约束审批人与提交人不同，驳回理由非空，决定审计有唯一索引 | 自审被拒，两个审批人竞争只有一次更新成功。[并发与撤权测试](../../tests/approval/approval.test.mjs) |
| [发布与恢复](../../apps/api/src/workflows.ts) | 发布锁定本人活动，校验申请 ID、修订、提交人和批准状态，复合外键保证只引用获批申请。新指针须高于原生效指针，接口没有要求等于最新草稿 | 恢复只复制已发布快照到新草稿，重新审批、发布才能改变生效版本。[发布测试](../../tests/approval/release.test.mjs) · [审计回滚](../../tests/approval/transactions.test.mjs) |

送审时 `approvals.report` 冻结名称、总数与失败数。它取同一活动下 `definition_snapshot` 与送审定义相等、已完成且断言为数组的最新一轮，按创建时间及 ID 倒序选取。它不含仿真外键，匹配依据也不含画布位置或修订号。因此只改标题后仍可能沿用已有摘要，之后重跑不会改写旧申请。

## 持久化执行怎样推进与恢复

图中菱形是代码判断，其余方框对应 `executions.status`。一次任务最多推进一个节点。等待到期后从已记录的下游节点继续，重试则留在原节点。

```mermaid
flowchart TB
  R["READY"] -->|立即可用| Step{"本次节点结果"}
  W["WAITING"] -->|到达唤醒时间| Step
  T["RETRYING"] -->|退避到期| Step
  Step -->|下一节点| R
  Step -->|需要等待| W
  Step -->|可重试且还有次数| T
  Step -->|正常结束| S["SUCCEEDED"]
  Step -->|引擎错误或重试耗尽| F["FAILED"]
  F -->|用户恢复| R
  R -->|取消| C["CANCELLED"]
  W -->|取消| C
  T -->|取消| C
```

1. **收事件。** [startExecution](../../packages/database/src/runtime/start.ts) 用 `(workflow_id, event_id)` 去重。相同来源且去掉 `revision` 后事件体相等，增加 `received` 并返回原执行。跨来源或其他内容不一致则拒绝。首次支付会在同一事务写演示订单、执行起始事件和审计，订单的客户或金额冲突会整体回滚。
2. **交给 Worker。** 数据库触发器在插入执行、更新 `version` 时维护 `execution_outbox`。旧行填 `done_at`，仍可推进的状态为新版本建行。[claimDeliveries](../../packages/database/src/runtime/outbox.ts) 每批最多认领 50 条到期记录，租约为 5 秒。[队列](../../apps/worker/src/runtime.ts)传递执行 ID 和版本。租约超时可补投，旧版本无法推进下一步。[中断与补投测试](../../tests/outbox.integration.mjs)
3. **落下一步。** [advanceExecution](../../packages/database/src/runtime/advance.ts) 只锁定版本相符、状态可推进且到期的行。节点记录、动作结果、执行进度和时间线在事务中一起落库。可重试故障和模型节点错误最多自动重试两次，分别等待 1 秒、2 秒。引擎错误直接失败。未处理的异常会回滚事务，后续靠投递恢复，区别于节点重试。
4. **恢复或取消。** [controlExecution](../../packages/database/src/runtime/control.ts) 仅对失败实例开放恢复，清零本节点尝试次数，保留原修订与之前输出。取消只适用于图中三种未结束状态，已经入账的动作保留。[响应丢失、恢复与取消测试](../../tests/recovery.integration.mjs)

### 为什么节点重试两次，账本可能只有一行

| 证据 | 记录粒度 | 解读方法 |
| --- | --- | --- |
| `execution_events` | 每个执行的 `seq` | 0 是开始，后续包含步骤和人工控制事件 |
| `node_executions` | 每个执行推进时的 `version` | 同一节点可有多次尝试。人工恢复和取消没有对应的节点尝试，序号可以跳过 |
| `demo_actions` | 每个执行和节点一条收据 | 使用 `action_key = 执行ID/节点ID` 复用结果，模拟响应丢失后仍能找到首次入账的券 |
| `demo_inventory` | 每个活动和券模板一行 | 首次缺省建账 10 张，锁库存行，只有成功发放才扣减。部分唯一索引按活动、客户、模板和 `limit_key` 限制成功领券 |

[RecordsController.detail](../../apps/api/src/records.ts) 在可重复读事务中查询时间线、节点尝试和动作收据。要查当前库存，再看 [RuntimeController.demo](../../apps/api/src/runtime.ts) 里对应活动和券模板的余量。出现「已领取」或「库存不足」时，执行可以正常结束。统计发券数需要筛选 `kind='coupon'` 且 `outcome='已发放'`。[动作入账逻辑](../../packages/database/src/runtime/ledger.ts) · [最后一张券竞争测试](../../tests/runtime.integration.mjs)

## 仿真与体验的生命周期

**一轮仿真。** `simulation_runs` 把定义、起点、事件、独立预期分别存为 `definition_snapshot`、`initial_state`、`events`、`expected`。可变的 `state` 包括虚拟时钟、事件游标、任务、节点轨迹、客户、订单、动作和库存。同一时刻先写业务事件，再推进到期节点。无后续事件及任务时 `state.done=true`，有独立预期才计算 `assertions`。完成后仍允许用 `until` 将时间往后推，不能倒退。[推进与断言](../../apps/api/src/simulations.ts) · [虚拟时钟](../../packages/simulation-engine/src/index.ts)

**两种归属。** 约束 `scene_scope` 要求普通轮次仅归属 `workflow_id`，场景轮次则填写 `scene_id + generation + scene_meta` 且不挂活动。工作台推进前锁行并比对轮次版本。场景按所有者串行修改，核对代次、会话修订、当前轮次，`scenario_receipts` 用 `(scene_id, key)` 和请求签名识别重复操作。旧键换内容会冲突。[场景事务](../../apps/api/src/scenarios/store.ts) · [并发推进测试](../../tests/simulation.integration.mjs)

| 操作 | 保留或清除什么 | 证据 |
| --- | --- | --- |
| 重跑与回放 | 重跑新建轮次，保留本代旧报告。回放按场景、代次、轮次读取，不再执行动作 | [场景运行](../../apps/api/src/scenarios/run.ts) · [历史测试](../../tests/scenarios/history.test.mjs) |
| 重置 | 删除旧代轮次与旧回执，代次加一，恢复初始定义，清空当前轮次。另存的独立活动保留 | [重置测试](../../tests/scenarios/reset.test.mjs) · [批量重置边界](../../tests/scenarios/batch.test.mjs) |
| 过期 | 不分访客或登录用户，场景 `touched` 达 24 小时未更新即失效。Worker 分批清理或重开时清除旧会话，外键级联删除对应轮次与回执 | [过期判断](../../packages/database/src/scenes.ts) · [重开](../../apps/api/src/scenarios/controller.ts) · [后台任务](../../apps/worker/src/main.ts) |

## 另外三类状态

- **登录会话。** `auth_sessions` 需未撤销、未过期且账号有效。`auth/activity` 只给仍有效的会话续期两小时。读取身份不会续期。每次受保护请求按用户角色和角色权限重新取权，撤权会影响后续请求。[会话校验](../../apps/api/src/auth.ts) · [时效与撤权测试](../../tests/auth.integration.mjs)
- **提案与模型。** `ai_sessions` 关联本人活动，`ai_messages` 从 `streaming` 进入 `completed`、`cancelled` 或 `failed`。有提案的已完成消息只能决定一次，应用时复核活动修订和修改前画布。`ai_tools` 记录工具步骤。`ai_calls` 必须且只能关联消息或执行两者之一。[消息过程](../../apps/api/src/copilot.ts) · [决定事务](../../apps/api/src/proposals.ts) · [提案冲突测试](../../tests/copilot/proposals.test.mjs)
- **知识索引。** `knowledge_docs` 从 `pending` 进入 `ready` 或 `failed`。云端文档需有对应提供方才能被索引任务领取。失败回滚该文档的分段写入，保留调用记录。分段以文档和序号为键，含词项、384 维本地向量及可选 512 维云向量。检索仅选就绪且可见的文档，私有文档要求本人且具有管理权限。`knowledge_calls` 分开记录索引、查询和重排。[索引与召回](../../packages/database/src/knowledge.ts) · [检索失败测试](../../tests/copilot/retrieval.test.mjs)

继续定位某次具体请求，可从[核心代码调用链](07-traces.md)找到提供方和消费方。涉及换版、重试或更改限领规则时，一并对照[设计决策与风险](08-decisions.md)。
