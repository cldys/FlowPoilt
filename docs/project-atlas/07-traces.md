# 07 核心代码调用链

[总览](README.md) · [上一份](06-data.md) · [下一份](08-decisions.md)

先看[业务流程](03-flows.md)确认用户正在做什么，再从浏览器的请求路径和返回编号进入下表。代码链接指向文件，旁边的符号名可用于搜索。以下 HTTP 路径均省略统一前缀 `/api`，以 `#/` 开头的是 PC 页面上的地址片段。

| 从浏览器观察到的现象 | 先记录 | 对应小节 |
| --- | --- | --- |
| 登录后入口变化，或空闲后退回访客页 | `/me` 返回的权限、`/auth/activity` 的状态码 | 1 |
| S05 还是错版，或另存后报告消失 | 场景会话 ID、`generation`、`revision`、`runId` | 2 |
| 保存冲突，或预检分数与预期不符 | 活动 ID、保存修订、仿真 ID 与进度版本 | 3 |
| 助手回复了，画布却没变 | `sessionId`、`messageId`、最后一帧、提案决定 | 4 |
| 审批人看到另一版，发布后没有发券 | 申请 ID、送审修订、`publishedRevision` | 5 |
| 同一订单多次点击或执行卡在等待 | `workflowId`、`eventId`、执行 ID、`version`、`availableAt` | 6 |
| 执行详情没有更新，或回放时少了一笔动作 | 执行 ID、事件 `seq`、节点 `attempt`、`actionKey` | 7 |

## 1. 从登录页到工作台权限

1. [App 与 Visitor](../../apps/web/src/main.tsx) 通过 [me](../../apps/web/src/api.ts) 查询 `GET /me`。未登录时，根路径和场景地址进入访客场景，其他地址显示登录页。网络错误有独立的重新连接入口。
2. [Login](../../apps/web/src/login.tsx) 调用 `login`，先 `POST /auth/login`，成功后再取 `/me`。[AuthController.login](../../apps/api/src/auth.ts) 使用 Redis 做登录频率控制，核对账号后在同一事务写 `auth_sessions` 和 `audit_events`，设置会话 Cookie。登录响应只表示认证成功，角色与权限由后一个请求返回。
3. [Workspace](../../apps/web/src/workspace.tsx) 按权限和地址选择视图。服务端 [SessionGuard.resolveSession / canActivate](../../apps/api/src/auth.ts) 每次查会话、有效用户与当前角色权限，再判断 `@Needs`。普通接口由 [api](../../apps/web/src/api.ts) 封装，[createApp](../../apps/api/src/bootstrap.ts) 为非 GET、HEAD 的请求检查 `X-FlowPilot` 标记。
4. [useSessionActivity](../../apps/web/src/session-activity.ts) 合并前台交互，上报 `POST /auth/activity`，服务端将有效会话的空闲期限更新到本次活动后两小时，返回 204。每分钟查询 `/me` 不续期。除登录外，封装的请求收到 401 时，客户端清理其他查询并把 `profile` 置空。退出经 `POST /auth/logout` 撤销会话。

核对 [身份与空闲期](../../tests/auth.integration.mjs)和[前台交互合并](../../tests/session-idle.browser.mjs)。若用户一直在阅读页面，区分轮询成功和实际交互上报。

## 2. S05 从场景副本到工作台草稿

[Home、Lab 与 stamp](../../apps/web/src/scenarios/index.tsx) 负责选择场景、提交用户动作并以服务端返回的 `Scene` 刷新当前副本。[ScenarioGuard 与 ScenariosController](../../apps/api/src/scenarios/controller.ts) 确定登录用户或访客的归属。

| 请求与入口 | 服务端调用、存储和返回消费 |
| --- | --- |
| `GET /scenarios`、`GET /scenario-sessions`，再 `POST /scenarios/S05/sessions` | `start` 用 [seedFor](../../apps/api/src/scenarios/catalog.ts) 固定模板和样例，仅把副本改成 `gt` 和 `day`。同身份同场景复用有效的 `scenario_sessions`。返回 ID 后进入 `#/scenarios/:id`，由 `GET /scenario-sessions/:id` 恢复 |
| `POST /scenario-sessions/:id/runs` | `run` → [mutate](../../apps/api/src/scenarios/store.ts) → [reserveRun](../../apps/api/src/scenarios/limits.ts) → [execute](../../apps/api/src/scenarios/run.ts)。新轮通过 `fresh` 写 `simulation_runs` 的 `scene_id` 与 `generation`，推进后保存状态与断言。返回 `current`、`history` 和可用的 `correction`，[Report](../../apps/web/src/scenarios/report.tsx) 按事件的首项差异定位节点 |
| `POST /scenario-sessions/:id/reward` | [Reward](../../apps/web/src/scenarios/reward.tsx) 提交接受、拒绝或手改。[advice / correct](../../apps/api/src/scenarios/correction.ts) 依匹配的报告调用本地预审，确认更新副本，拒绝保留定义。当前报告仍指向旧快照，需要再次发起 `runs` |
| `GET /scenario-sessions/:id/runs/:runId` | [Replay](../../apps/web/src/scenarios/history.tsx) → `replay` → `own(..., false)` → `readRun`。按会话、代次、轮次读取历史，不刷新会话触达时间 |
| `POST /scenario-sessions/:id/reset` | `reset` → `mutate` → `restore`。删除该代报告与旧回执，递增代次，恢复原始副本。重置前打开的页面需要重新读取 |
| `POST /scenario-sessions/:id/copy-draft` | [CopyDraft](../../apps/web/src/scenarios/copy.tsx) 在访客登录前保留复制意图，登录后再次确认。`copy` 校验权限与来源，[saveDraft](../../apps/api/src/scenarios/copy.ts) 只取定义和布局，经 `createDraft` 创建独立活动。响应为新活动的 `{id}`，前端打开 `#/workflows/:id` |

**重复请求有两种含义。** `mutate` 在归属锁内先核对 `scenario_receipts`，相同请求键和签名返回当前视图，键复用但内容不同或新请求携带过期进度则返回 409。S03 的「重复投递 O03」是另一条场景指令，`execute` 检查已消费事件并递增 `scene_meta.duplicateCount`。要核实持久化执行如何防重，读第 6 节。

对应测试有[请求回执与代次](../../tests/scenarios/sessions.test.mjs)、[限额与并发槽位](../../tests/scenarios/limits.test.mjs)、[纠错与重复事件](../../tests/scenarios/rewards.test.mjs)、[登录后复制](../../tests/scenarios/copy.test.mjs)。

## 3. 同一张画布的保存与仿真

```mermaid
flowchart TD
    E["Studio · doc 当前画布"] --> V["POST /workflows/:id/validate"]
    V --> I["返回 issues，用于定位"]
    E --> S["PUT /workflows/:id/draft"]
    S --> W["workflows 和 workflow_versions"]
    W --> A["savedAs 更新已保存修订"]
    E --> L["SimulationLab · POST /simulations"]
    L --> R["simulation_runs 固定 definitionSnapshot"]
    R --> P["POST /simulations/:id/advance"]
    P --> Q["返回 state、version 和 assertions"]
    R --> Q
    Q --> T["show 定位事件与节点"]
```

**保存链路。** [DraftDialog](../../apps/web/src/workspace.tsx) 新建时 `POST /workflows`，进入画布后 [Studio](../../apps/web/src/editor/index.tsx) 用 `GET /workflows/:id` 的结果初始化 [storeFor](../../apps/web/src/editor/model.ts)。`edit` 维护 `doc` 与撤销、重做栈。保存用 `PUT /workflows/:id/draft` 提交 `baseRevision`、标题、规则和文档，包括视口。

- [WorkflowController.update](../../apps/api/src/workflows.ts) 按所有者、活动 ID 和基准修订条件更新 `workflows`，再由 `appendVersion` 追加 `workflow_versions`，并在同一事务写审计。仅改元数据且未传文档时继承上一版定义、布局和视口。
- 成功时 `detailSchema` 解析响应，`savedAs` 更新保存基准。如果保存过程中继续编辑，保留新 `doc`。修订冲突返回 409，[RemoteComparison](../../apps/web/src/editor/comparison.tsx) 重新取远端内容，用户可另存独立副本。
- `problems` 区分[文档格式](../../packages/contracts/src/workflow/schema.ts)与[图结构、变量引用](../../packages/contracts/src/workflow/validate.ts)。编辑器保存检查格式，运行前还要检查图。单独调用 `validate` 只返回 `valid` 和 `issues`。核对[版本与校验](../../tests/editor.integration.mjs)及[旧页另存](../../tests/editor.browser.mjs)。

**仿真链路。** [SimulationLab](../../apps/web/src/editor/simulation.tsx) 取 `GET /simulations/examples` 的用例，向 [SimulationsController.create](../../apps/api/src/simulations.ts) 提交当前 `definitionSnapshot`、起点、事件、可选预期与指令。服务端查活动归属，调用 [newSimulation / advanceSimulation](../../packages/simulation-engine/src/index.ts)。提供预期时，每个触发事件必须恰好匹配一条预期。按虚拟时刻接收业务事件、推进到期任务，写入以 `workflow_id` 关联的 `simulation_runs`。

- 单步续跑带本轮 `version`。服务端锁定原记录，用本轮快照推进，记录新状态并递增版本。过期返回 409，从历史用 `GET /simulations/:id` 重载。重跑由 `caseOf` 复用原始用例，提交当前画布创建新轮。
- [assess](../../packages/simulation-engine/src/assertions.ts) 在本轮结束且有预期时才比较。它按事件从轨迹和动作还原实际结果，返回 `actual` 和 `differences`。客户端 `show` 选择首个偏差，按 `nodeId` 高亮路径，当前画布仍有同 ID、同类型节点才聚焦。
- 追 **O03** 时，从 [fiveOrders](../../apps/api/src/examples.ts) 的 `E-O03` 看实付 `10000` 分，再看 [compileWorkflow.step](../../packages/workflow-engine/src/index.ts) 的比较出口。错版跳过发券，断言回溯金额条件。追 **O05** 时先查 O04 的已发放记录，再看 [couponLimitKey](../../packages/workflow-engine/src/services.ts) 是否按上海自然日切换了限领键。核对[两轮隔离、错单定位、过期版本](../../tests/simulation.integration.mjs)。

## 4. 助手生成提案后，哪一步改变画布

[Copilot](../../apps/web/src/editor/copilot.tsx) 先以 `POST /ai/sessions` 建立会话。用户发送指令时，`send` 经 `messages` 把指令、画布、已保存修订、来源和预审上下文发至 `POST /ai/sessions/:id/messages`。[CopilotController.open / send](../../apps/api/src/copilot.ts) 在 `ai_sessions` 绑定用户与活动，核对当前修订，读取预审依据，再插入 `ai_messages`。下列分支共用这一入口。

| 用户意图 | 关键分支和数据边界 |
| --- | --- |
| 生成或编辑流程 | 预置模式走 `intent`，模型模式经 [requestModel](../../packages/database/src/model.ts) 取得候选命令。[propose](../../apps/api/src/proposals.ts) 校验命令，再按类型进入 [createGraphProposal](../../apps/api/src/copilot-graph.ts) 或 [configProposal](../../apps/api/src/config-proposal.ts) 等分支，产出前后文档和差异 |
| 预审 | [evidence / review](../../apps/api/src/review.ts) 在带 `runId` 时只接受本活动已完成、定义匹配且有断言的仿真，取有差异的事件。通用模型预审经 `reviewWorkflow`，不把建议写回原报告 |
| 生成边界用例 | `source=cases` 仅支持会员满额礼这一类规则。[intent](../../apps/api/src/proposals.ts) 从原文提取实付门槛和券面额，核对活动期间每人限一次的条件。[rewardCases](../../apps/api/src/examples.ts) 构造五笔候选样本，返回 `sample` 供用户核对。条件不全时提示补充原文 |
| 知识问答 | [retrieve](../../packages/database/src/knowledge.ts) 先按 `visibleDocs` 和 `ready` 过滤。仅授权的云端候选可送去重排，符合条件时模型从原句中选引用。[Reference](../../apps/web/src/editor/knowledge.tsx) 展开时再次 `GET /knowledge/:id` 校验可见性 |

知识问答的上游在 [Knowledge](../../apps/web/src/editor/knowledge.tsx) → [KnowledgeController.upload](../../apps/api/src/knowledge.ts) 的 `POST /knowledge`。管理员提交文档后写 `knowledge_docs`，前端轮询待处理状态。[Worker 的 pulse](../../apps/worker/src/main.ts) 调用 `indexNextDocument`，分段写 `knowledge_chunks`，索引失败时回滚本篇分段并标记 `failed`。索引与检索的调用记在 `knowledge_calls`，模型请求另记 `ai_calls`。

**等待回复和应用提案分两步。**

1. `messages` 用 POST 的响应流读取 SSE 帧。`tool` 更新进度，`text` 追加文字，`done` 携带 `messageId` 和可选 `patch`、引用或样本。服务端记录 `ai_tools` 与消息状态。HTTP 200 只代表流已建立，仍可能收到 `error`。停止操作会中断读取，尚未确认的提案不会修改画布。
2. [Preview.decide](../../apps/web/src/editor/copilot.tsx) 用消息 ID 调 `POST /ai/proposals/:id/decision`。[decide](../../apps/api/src/proposals.ts) 锁消息和活动，应用时核对修订与 `patch.before`，记录决定与审计，返回 `patch.after` 对应文档。前端再次核对等待期间画布与保存基准，调用一次 `edit`，可整批撤销。若等待时改动，界面提示重新生成。此时持久化的决定与草稿修订分开，必须显式保存才有新版本。

核对[进度和中断](../../tests/copilot/progress.test.mjs)、[旧提案与重复确认](../../tests/copilot/proposals.test.mjs)、[预审报告范围](../../tests/copilot/general-review.test.mjs)、[知识库隔离](../../tests/copilot/retrieval.test.mjs)。分类与文案节点使用第 6 节的 Worker 路径。

## 5. 从工作台一行活动追到审批决定与发布指针

[useCampaigns](../../apps/web/src/api.ts) 调用 `GET /workflows?includeStatus=1`。[WorkflowController.list](../../apps/api/src/workflows.ts) 将活动当前修订与该修订的申请、当前发布版本分别关联。若 `revision === publishedRevision`，状态为 `PUBLISHED`，否则取该修订的审批状态，缺省为 `DRAFT`。[CampaignActions / CampaignDialog](../../apps/web/src/campaign-actions.tsx) 据此展示操作、核实申请并提交。

| 动作和路由 | 服务端逻辑与持久化 | 返回后看哪里 |
| --- | --- | --- |
| `POST /workflows/:id/submissions` | [ApprovalController.submit](../../apps/api/src/approvals.ts) 锁定本人最新已保存修订、验证图、插入 `approvals`。从同活动、同定义的已完成仿真中选最近一份有断言的报告，只保存汇总。重复送审返回 409 | 工作台刷新状态。送审请求体仅含修订号，审批快照取自 `workflow_versions` |
| `GET /approvals` 与 `GET /approvals/:id` | `list` 返回本人或有权处理的申请，`snapshot` 按申请读取目标修订和上一次送审内容 | [ReviewTasks](../../apps/web/src/review-tasks.tsx) 按申请 ID 跳到 `#/approvals/review/:id`，[Snapshot](../../apps/web/src/approvals.tsx) 解析 `approvalDetail`，不读取对方当前草稿 |
| `POST /approvals/:id/decision` | `decide` 在事务内复核并锁定审批权限记录，只更新其他人且仍为 `PENDING` 的申请。自审 403，竞争落败 409 | 审批页刷新，运营刷新后看到待发布或驳回理由 |
| `POST /workflows/:id/releases` | `publish` 锁活动，核对所有者、`approvalId`、修订、批准状态和发布指针，写 `releases` 并更新 `workflows.published_revision` | [Releases](../../apps/web/src/approvals.tsx) 通过 `GET /workflows/:id/releases` 查看历史。没有新事件时，执行列表保持不变 |
| `POST /workflows/:id/restore` | `restore` 用 `baseRevision` 防止覆盖新草稿，将指定已发布快照复制为新修订，保留原指针 | 页面提示新修订号，需要重新送审 |

提交申请、决定、发布和恢复都在对应事务内写 `audit_events`。[活动时间线](../../apps/web/src/campaign-timeline.tsx) 按活动汇总创建、修改及上述操作，使用[只读接口](../../apps/api/src/workflows.ts)关联审批申请及版本快照，展示实际操作人和审批意见。核对[审批人指定快照](../../tests/review-tasks.browser.mjs)、[审计失败回滚](../../tests/approval/transactions.test.mjs)与[跨版本发布](../../tests/approval/release.test.mjs)。

## 6. 事件如何推进到一笔模拟动作

[Start](../../apps/web/src/runs.tsx) 把手动测试发到 `POST /executions`，注册和支付测试发到 `POST /events`。两者均指定保存修订。发布演示统一发到 `POST /published-events`，禁止指定修订或故障设置。三个入口在 [RuntimeController.start](../../apps/api/src/runtime.ts) 汇合。

```mermaid
sequenceDiagram
    participant UI as Start
    participant API as RuntimeController
    participant DB as PostgreSQL
    participant W as Worker
    participant Q as BullMQ
    UI->>API: 提交事件
    API->>DB: startExecution 固定修订并写入实例
    DB->>DB: 触发器写入待投递步骤
    DB-->>API: 提交事务
    API-->>UI: id、status、revision、duplicate
    W->>DB: claimDeliveries 认领到期记录
    W->>Q: addBulk 投递执行 ID 和版本
    Q-->>W: step 作业
    W->>DB: advanceExecution 锁定匹配版本
    W->>W: graph.step 和节点服务
    W->>DB: 记录尝试、动作和新版本
    DB->>DB: 关闭旧投递，按状态安排下一步
```

上图画的是首次接收有效事件的路径。接口成功后前端按 `id` 打开执行详情，后续步骤由 Worker 独立推进。

1. **固定版本与事件去重。** [startExecution](../../packages/database/src/runtime/start.ts) 为新发布事件锁定当前指针，重复发布事件优先使用原执行的修订。读取 `workflow_versions`、编译图并检查入口和用户。以 `(workflow_id,event_id)` 防重，来源一致且事件剔除 `revision` 后内容相同才增加 `received` 并返回原实例。只有首次写入会记录支付订单、`STARTED` 和审计。冲突报 400，订单写入失败会回滚本次执行。
2. **可靠投递。** [schedule_execution_step](../../packages/database/src/migrations/1797292804000-runtime-outbox.ts) 在 `executions` 新增或版本更新时同步处理 `execution_outbox`。[claimDeliveries](../../packages/database/src/runtime/outbox.ts) 按租约认领到期任务，[runtimeQueue](../../apps/worker/src/runtime.ts) 把 ID 与版本发入 BullMQ。投递后未推进版本的记录可在租约到期后再次领取。
3. **按节点推进。** [advanceExecution](../../packages/database/src/runtime/advance.ts) 要求版本一致、状态可运行且已到期，失效投递返回 `false`。按实例固定的修订取图，调用 [graph.step](../../packages/workflow-engine/src/index.ts)。若返回 `request`，经 [performRequest](../../packages/workflow-engine/src/services.ts) 获取服务结果，再交回同一节点完成该步。`record` 写 `node_executions`、更新实例并追加 `execution_events`。
4. **记账与模型。** [applyAction](../../packages/database/src/runtime/ledger.ts) 先查执行和节点的原回执，再按活动与券模板锁库存、查同用户限领历史。无论「已领取」「库存不足」还是「已发放」都有 `demo_actions`，仅成功发放扣库存。[executeAiNode / checkNodeResponse](../../packages/database/src/runtime/ai.ts) 处理配置网关时的分类和文案，调用记录关联执行和节点。无网关走预置分支。

三个不同的编号分别防止**同一事件重复建实例、旧任务推进新步骤、同一动作重复记账**。可对应检查[并发库存](../../tests/runtime.integration.mjs)、[补投与版本](../../tests/outbox.integration.mjs)、[响应丢失](../../tests/recovery.integration.mjs)与[模型节点失败](../../tests/copilot/nodes.test.mjs)。

## 7. 执行详情、恢复与回放

- **读取。** [Overview / Details](../../apps/web/src/runs.tsx) 先用 `GET /executions` 按 `workflowId`、`revision`、`source` 查本人最近 100 条匹配记录。进入详情后，`GET /executions/:id` 由 [RecordsController.detail](../../apps/api/src/records.ts) 在同一数据库快照汇总事件、节点尝试、动作及模型用量，前端用 `executionDetail` 解析。
- **实时更新。** 仅非终态实例建立 `EventSource`，连接 `GET /executions/:id/events?after=当前版本`。服务端 `events` 优先采用重连的 `Last-Event-ID`，每批复核权限。前端用递增序号触发详情重取，收到 `complete` 或 `revoked` 后关闭并刷新。这里由 SSE 通知刷新，区别于第 4 节直接消费文本片段的 POST 流。
- **恢复或取消。** `POST /executions/:id/resume` 与 `POST /executions/:id/cancel` → `RuntimeController.control` → [controlExecution](../../packages/database/src/runtime/control.ts)。仅失败实例可以从原节点恢复。可执行、等待、重试中的实例可取消。两者都更新版本并留事件、审计，旧投递不能再推进。页面无论成功或失败都重新读详情。
- **回放。** 终态时点击「只读回放」改变本地 `cursor`，按 `seq` 选择事件、步骤和已出现的动作。整轮统计保持整轮口径，不重新调用模型或动作服务。发送新的演示事件需要在执行中心选择已发布活动。

从[断线续传与隔离](../../tests/records.integration.mjs)、[浏览器断网恢复](../../tests/runtime.browser.mjs)或[五单全链路](../../tests/approval/journey.test.mjs)可查具体验证条件。若要变更这些路径，结合[模块依赖](05-dependencies.md)和[设计决策与风险](08-decisions.md)评估影响。
