# 05 模块依赖图

[总览](README.md) · [上一份](04-architecture.md) · [下一份](06-data.md)

**要改一条业务规则，先沿箭头找定义，再逆着箭头找使用者。** 例如更改发券限领的算法，在单步引擎里只改一处，就会波及场景、工作台仿真、测试运行、发布后的演示。还要单独检查数据库约束、历史快照与前端选项，这些依赖有些看不到导入语句。

## 包之间的直接依赖

下图按仓库各 `src` 下的 TypeScript 导入和导出整理。实线从使用者指向提供者，包含类型引用。虚线表示只在应用清单中声明的内部依赖。省略第三方包。跨进程的 HTTP、数据库和消息队列关系另见[系统架构图](04-architecture.md)。

```mermaid
flowchart TB
    Web["apps/web"] --> C["contracts"]
    API["apps/api"] --> C
    API --> K["config"]
    API --> D["database"]
    API --> S["simulation-engine"]
    W["apps/worker"] --> D
    W --> K
    W -.->|"仅清单声明"| C
    D --> K
    D --> C
    D --> E["workflow-engine"]
    S --> C
    S --> E
    E --> C
```

三个应用的直接依赖可分别查 [Web](../../apps/web/package.json)、[API](../../apps/api/package.json) 和 [Worker](../../apps/worker/package.json)。Worker 当前两个入口 [main.ts](../../apps/worker/src/main.ts) 和 [runtime.ts](../../apps/worker/src/runtime.ts) 直接用 `config`、`database`，通过后者间接执行单步引擎。Web 的业务代码只导入一个内部包 `contracts`。浏览器点“仿真预检”后，调用引擎的是 API。

| 共享包 | 核心责任与查找入口 | 变动时沿哪些路径检查 |
| --- | --- | --- |
| [contracts](../../packages/contracts/src/index.ts) | Zod 协议、类型、[节点注册表](../../packages/contracts/src/workflow/schema.ts)、[图校验](../../packages/contracts/src/workflow/validate.ts)、[模板](../../packages/contracts/src/workflow/templates.ts) | 画布、导入、服务端请求与响应、旧修订及两条执行路径。这里有可执行代码，单做类型检查不足以发现所有解析失败 |
| [workflow-engine](../../packages/workflow-engine/src/index.ts) | `compileWorkflow` 编译定义，`step` 解析变量并做单步决策。需要外部结果时返回 `request`，由调用方传入 [NodeServices](../../packages/workflow-engine/src/services.ts) 再回填 | [虚拟时钟与沙箱](../../packages/simulation-engine/src/index.ts)和[持久化推进](../../packages/database/src/runtime/advance.ts)都调用 `performRequest`。两边注入的时钟、查询、权益和模型服务不同 |
| [simulation-engine](../../packages/simulation-engine/src/index.ts) | `newSimulation` 固定快照，`advanceSimulation` 推进事件和任务，[assess](../../packages/simulation-engine/src/assertions.ts) 按独立预期判定差异 | 两类仿真入口和报告消费者。审批冻结报告摘要，预审可以读失败明细 |
| [database](../../packages/database/src/index.ts) | `createDatabase` 显式登记迁移，并导出[执行入口](../../packages/database/src/runtime/start.ts)、[控制](../../packages/database/src/runtime/control.ts)、[推进](../../packages/database/src/runtime/advance.ts)、[投递](../../packages/database/src/runtime/outbox.ts)、[模型](../../packages/database/src/model.ts)与[检索](../../packages/database/src/knowledge.ts) | API 与 Worker 共用。查表字段时还要搜 API 内的 SQL。新增迁移文件后需核对登记列表，连接配置关闭了自动同步与自动运行迁移 |
| [config](../../packages/config/src/index.ts) | `readConfig` 解析服务端环境，生成 Redis 选项和按数据库名区分的心跳键 | [API Services](../../apps/api/src/services.ts)、Worker 和[数据库 CLI](../../packages/database/src/cli.ts)。模型与[检索提供方](../../packages/database/src/dashscope.ts)在各自适配器里另读环境 |

## 包内如何分工

同一行按用户入口、服务端职责和其他使用者组织，便于从页面反查影响范围。文件间既有直接调用，也有通过协议和数据表形成的联系。

| 功能 | 浏览器入口 | 服务端与容易漏掉的使用者 |
| --- | --- | --- |
| 身份与工作台 | [main.tsx](../../apps/web/src/main.tsx) → [workspace.tsx](../../apps/web/src/workspace.tsx)，共用 [api.ts](../../apps/web/src/api.ts) 的查询缓存 | [auth.ts](../../apps/api/src/auth.ts) 解析会话和权限，受保护的控制器从 [AppModule](../../apps/api/src/app.ts) 注册。调整会话时还要检查[前台操作续期](../../apps/web/src/session-activity.ts)和[事件流复查](../../apps/api/src/records.ts) |
| 编辑和修订 | [编辑器](../../apps/web/src/editor/index.tsx) 组合画布、属性、仿真和助手。[storeFor](../../apps/web/src/editor/model.ts) 分开保存基线、当前文档、撤销和重做栈 | [workflows.ts](../../apps/api/src/workflows.ts) 管理草稿、历史、恢复与发布。[场景另存](../../apps/api/src/scenarios/copy.ts)也调用 `createDraft`。[差异对比](../../apps/web/src/editor/comparison.tsx)还被审批页复用 |
| 送审和发布 | [活动操作](../../apps/web/src/campaign-actions.tsx)、[待办](../../apps/web/src/review-tasks.tsx)与[审批页](../../apps/web/src/approvals.tsx)共享[展示逻辑](../../apps/web/src/approval-display.ts) | [approvals.ts](../../apps/api/src/approvals.ts) 写申请和决策。[workflows.ts](../../apps/api/src/workflows.ts) 读取审批结果、写发布指针，[startExecution](../../packages/database/src/runtime/start.ts) 在新事件到来时解析该指针 |
| 场景和工作台预检 | [场景页](../../apps/web/src/scenarios/index.tsx) 与[编辑器预检](../../apps/web/src/editor/simulation.tsx)各有交互状态 | [场景控制器](../../apps/api/src/scenarios/controller.ts) 通过 [store](../../apps/api/src/scenarios/store.ts) 控制归属和代次，再由 [run](../../apps/api/src/scenarios/run.ts) 推进。工作台走 [simulations.ts](../../apps/api/src/simulations.ts)。两者共用引擎和表，读取报告的过滤条件不同 |
| 助手编排和预审 | [助手面板](../../apps/web/src/editor/copilot.tsx) 展示进度、预览、接受或拒绝 | [copilot.ts](../../apps/api/src/copilot.ts) 分派请求。[proposals.ts](../../apps/api/src/proposals.ts) 组合[新图生成](../../apps/api/src/copilot-graph.ts)与[现有配置修改](../../apps/api/src/config-proposal.ts)。[review.ts](../../apps/api/src/review.ts) 也使用提案校验逻辑，[S05 纠错](../../apps/api/src/scenarios/correction.ts)又复用预审的演示分支 |
| 知识库 | [知识面板](../../apps/web/src/editor/knowledge.tsx) 和助手中的知识问答 | [knowledge.ts](../../apps/api/src/knowledge.ts) 负责上传、搜索与查看。[共享检索实现](../../packages/database/src/knowledge.ts)同时提供 `indexNextDocument` 给 Worker、`retrieve` 给搜索与助手，`visibleDocs` 还用于原文读取 |
| 执行与回放 | [runs.tsx](../../apps/web/src/runs.tsx) 显示模拟数据、执行和事件 | [runtime.ts](../../apps/api/src/runtime.ts) 处理事件、取消、恢复和演示数据。[Worker 队列](../../apps/worker/src/runtime.ts) 驱动推进。[records.ts](../../apps/api/src/records.ts) 独立读步骤、流水与用量，回放不会触发新的推进 |

### 一个没有直接 import 的例子

[工作台查询](../../apps/web/src/api.ts)的 `useCampaigns` 请求 `GET /api/workflows?includeStatus=1`，用 [campaignSummary](../../packages/contracts/src/index.ts) 解析 `revisionStatus`。[WorkflowController.list](../../apps/api/src/workflows.ts) 针对带参数的请求才返回该字段。当前修订等于发布修订时显示已发布，否则查**当前修订**的申请状态，缺省为草稿。

因此修改“已发布”的定义时，除了看[活动表格](../../apps/web/src/workspace.tsx)和[行内操作](../../apps/web/src/campaign-actions.tsx)，还要看送审、发布、另存新修订后的筛选结果、无参数客户端与[工作台浏览器用例](../../tests/workspace.browser.mjs)。把有过发布历史的活动一律显示为已发布，会遮住用户正在处理的新稿。

## 用“限领周期”推演一次变更

下面是影响分析示例。当前通用工作流支持按活动、按日和按订单限领。假设将来需要扩展可选周期，先界定哪些入口需要支持，再沿下图找验证点。

```mermaid
flowchart LR
    Field["coupon.config.limit"] --> UI["属性面板与摘要"]
    Field --> AI["编排、预审与修复"]
    Field --> Rule["couponLimitKey"]
    Rule --> Sim["仿真 actions 和 inventory"]
    Rule --> Ledger["持久化 demo_actions"]
    Sim --> Report["逐单断言、场景"]
    Ledger --> Index["库存锁与唯一索引"]
```

1. **找所有产生该值的地方。** [节点定义](../../packages/contracts/src/workflow/schema.ts)与[模板](../../packages/contracts/src/workflow/templates.ts)决定合法值和默认值。[属性面板](../../apps/web/src/editor/panels.tsx)用编辑器的 `limits`，而 [Copilot](../../apps/api/src/copilot-graph.ts) 有自己的文案映射和 `checkTiming`。旧文档也要能读回。
2. **看业务入口是否有意收窄。** [S05 手工纠错](../../apps/web/src/scenarios/reward.tsx)和[场景协议](../../packages/contracts/src/scenarios.ts)只提供 `day` 和 `campaign`，用来复现跨日多发。通用属性面板的选项数不能直接当作场景的验收标准。
3. **检查两套账本。** [couponLimitKey](../../packages/workflow-engine/src/services.ts) 按上海自然日或订单等生成键。仿真使用事件发生时间，持久化[账本](../../packages/database/src/runtime/ledger.ts)在缺少该时间时回退到执行创建时间。[唯一索引](../../packages/database/src/migrations/1797292803000-runtime.ts)包含活动、用户、模板和限领键，未包含修订号。改变键格式时需评估已有回执能否继续阻止重复领取。
4. **按结果选回归。** [提案校验](../../tests/copilot/flexible.test.mjs)检查文字与配置一致，[S05](../../tests/scenarios/rewards.test.mjs)检查 O05 次日多发和拒绝修改，[并发测试](../../tests/runtime.integration.mjs)检查同人多单与最后一张券，[发布测试](../../tests/approval/release.test.mjs)覆盖换版仍限领。只核对总发券数会漏掉受益人变化。

## 构建与外围依赖

- [pnpm 工作区](../../pnpm-workspace.yaml)收录三个应用和五个共享包。[Turbo](../../turbo.json) 让 `build`、`typecheck` 先等上游包构建。[Vite](../../apps/web/vite.config.ts) 把 `contracts` 别名指向源码，而 [API](../../apps/api/package.json) 和 [Worker](../../apps/worker/package.json) 的开发命令监听编译后的 `dist`。改共享包后重新 `pnpm build`，避免页面与服务端加载不同版本。
- [根脚本](../../package.json)的 `pnpm test` 构建后只匹配 `tests/*.test.mjs`。审批、场景和 Copilot 的子目录，及独立的集成与 PC 浏览器测试，需按[质量工作流](../../.github/workflows/quality.yml)核对实际覆盖范围。真实模型评测另见[模型说明](../model-evaluation.md)。

继续查表和状态约束可读[数据模型与状态机](06-data.md)。按用户操作逐步下钻可读[核心代码调用链](07-traces.md)。
