# 08 设计决策与风险清单

[总览](README.md) · [上一份](07-traces.md)

改 FlowPilot 之前，先问这次改动会影响哪一种判断。**谁能做、对哪一版做、什么时候做、做完能否再做**，分别牵涉授权、快照、调度和账本。下面把已有决策、可观察的限制、以及后续建议分开记录。

## 这套系统如何演进

以下按仓库提交追溯到 `d4a6d9f`，日期取作者日期。短哈希可在仓库根目录用 `git show --stat d4a6d9f` 这样的命令查阅。设计文档解释当时的取舍，确认当前行为还要回看实现和回归用例。

| 时间和提交 | 当时解决的问题 | 现在仍然影响什么 |
| --- | --- | --- |
| 12 月 15 日 · `b034cce`、`7f3c445`、`fafcd99` | [按身份隔离资源](../../openspec/changes/archive/2026-12-15-establish-project-foundation/design.md)，从私有草稿演进到[保留图的历史修订](../../openspec/changes/archive/2026-12-15-add-workflow-editor/design.md) | 客户端带上基准修订，服务端查当前权限和归属。后续审批与执行可以指向一个不再被覆盖的版本 |
| 12 月 15 日 · `f742651`、`ab94177`、`ca15971` | [等待跨重启、投递可能重复](../../openspec/changes/archive/2026-12-15-add-workflow-runtime/design.md) | 单步计算独立于进程。数据库保存进度与到期投递，Redis 队列负责送达，模拟账本另行检查重复动作 |
| 12 月 15 日 · `6bfd3d9`、`3228501`、`b451a51` | [同样的发券总数可能掩盖错单](../../openspec/changes/archive/2026-12-15-add-simulation-lab/design.md)，[访客也需要可重复的实验](../../openspec/changes/archive/2026-12-15-add-scenario-center/design.md) | 两种仿真入口共用执行语义、替换时钟和账本。样本预期置于执行器之外，访客副本有自己的身份和代次 |
| 12 月 15 日 · `ac0c1fb`、`f13525a`、`54254cc` | [建议需要本人确认](../../openspec/changes/archive/2026-12-15-add-ai-copilot/design.md)，[生效版本还需要他人批准](../../openspec/changes/archive/2026-12-15-add-approval-release/design.md) | 确认、保存、送审、批准、发布和触发各有证据。恢复历史内容也要生成新修订 |
| 12 月 15 至 16 日 · `2244482`、`51859db` | 让作品可[本机演示](../../delivery/README.md)和[讲解](../architecture/README.md) | 源码和交付镜像有各自的构建时间。旧录像和镜像不能证明新的源码行为 |
| 12 月 24 日 · `1e68746`、`788f871`、`e504de5` | [最新状态与生效版本容易混淆](../../openspec/changes/archive/2026-12-24-show-campaign-status/design.md)，需要[筛选排序](../../openspec/changes/archive/2026-12-24-add-campaign-table-controls/design.md)并[准确找到待审快照](../../openspec/changes/archive/2026-12-24-add-workspace-campaign-actions/design.md) | 列表用 `includeStatus=1` 请求新增字段，审批任务按申请 ID 深入，工作台按权限组合。老客户端仍可取旧响应 |
| 12 月 24 日 · `761c149`、`d4a6d9f` | [持续编辑时保持会话](../../openspec/changes/archive/2026-12-24-renew-idle-sessions/design.md)，解决[助手受固定模板限制](../../openspec/changes/archive/2026-12-24-expand-copilot-workflows/proposal.md)的问题 | 登录续期取决于前台操作。模型可为非模板活动建图、修改配置和预审，[结构与指令校验](../../openspec/changes/archive/2026-12-24-expand-copilot-workflows/design.md)仍在服务端执行 |

## 三个值得保留的取舍

### 1. 共用单步计算，分开控制时间和副作用

同一张图在仿真和持久化执行里应走向相同的条件出口。两条路径都使用[单步引擎](../../packages/workflow-engine/src/index.ts)。[仿真引擎](../../packages/simulation-engine/src/index.ts)按虚拟时间消费样本，同一时刻先施加外部事件，随后唤醒等待的节点。[持久化执行](../../packages/database/src/runtime/advance.ts)要处理事务、超时、进程退出和重试。

代价是新增节点时要为两条路径分别提供结果。即使 S01 能瞬间推进 72 小时，仍需[跨进程恢复测试](../../tests/recovery.integration.mjs)核对持久化唤醒。反过来，队列跑通也不能证明会员刚好满 100 元的判断正确。

### 2. 允许再次投递，为每种重复选择不同的判据

| 重复的是什么 | 用什么识别 | 为什么需要另一层判断 |
| --- | --- | --- |
| 同一个事件 | [活动和事件编号](../../packages/database/src/runtime/start.ts)，还要核对事件内容 | 同一人完全可以在第二天产生一笔新订单 |
| 同一次执行的旧任务 | [执行 ID 和调度版本](../../packages/database/src/migrations/1797292804000-runtime-outbox.ts) | 成功入队后进程仍可能中断。[租约](../../packages/database/src/runtime/outbox.ts)到期可补投，已经推进的旧版本不能再推进 |
| 同一个动作重试 | [执行 ID 与节点 ID](../../packages/database/src/runtime/ledger.ts) | 节点可能在已记账后丢失响应，重试应读回原回执 |
| 不同订单命中同一限领规则 | [活动、用户、券模板和限领键](../../packages/database/src/migrations/1797292803000-runtime.ts) | 同一活动换修订仍要遵守适用的限领范围。O04 和 O05 的事件编号不同，活动限领仍生效 |

这些保证以当前数据库内的模拟动作实现为前提。没有证据能据此推断外部券商、短信服务或其他真实系统会提供相同保证。

### 3. 让人工决定和机器判断各自留下证据

[Copilot 提案](../../apps/api/src/proposals.ts)说明拟改什么，[逐项断言](../../packages/simulation-engine/src/assertions.ts)说明运行后哪里不符，[审批](../../apps/api/src/approvals.ts)记录谁批准哪份快照，[发布](../../apps/api/src/workflows.ts)选定新事件使用的版本。**批准并不证明仿真全绿。** 提交时查找同一活动、相同流程定义、已完成并有断言数组的最近一份报告，冻结的是汇总。可以没有匹配报告，也可以有偏差。

例如只改了活动说明、未改图，旧定义的报告仍可能匹配。审批人应同时核对原文、图和用例。若未来希望规定「每个修订必须有一份全通过报告」，需要先定义报告与修订、规则文本及独立预期的绑定关系，确认缺报告和失败时的产品行为。

## 风险清单

以下顺序是维护建议，按误发、错版、丢失工作等后果安排检查。表中描述触发条件与现有防护，不代表仓库已经发生相应故障。

| 何时要查 | 可能看到的结果 | 现有保护与剩余边界 | 首先复核 |
| --- | --- | --- | --- |
| 改活动流程、券模板或限领周期 | 测试发过券，发布后本应达标的用户显示已领 | 同一活动的测试和发布演示共享模拟账本，修订号未参与券限领键。想从零核对五笔时用新活动，发布前走仿真 | [账本](../../packages/database/src/runtime/ledger.ts) · [换版与并发](../../tests/runtime.integration.mjs) |
| 改送审、列表或发布入口 | 工作台新稿与审批人看到的版本不同 | 这是合法情况。列表以最新稿为准，发布要求本人指定已批准的准确修订并推进生效指针，允许有更高的新稿。核对申请 ID、修订、现行指针与新旧任务 | [发布用例](../../tests/approval/release.test.mjs) · [工作台](../../tests/workflows.integration.mjs) |
| 改待投递任务或重试 | 入队成功，执行却停在等待中，或者收到重复任务 | 查询到期时间、租约、执行版本及回执。心跳正常不能单独证明每个任务已推进 | [补投与双 Worker](../../tests/outbox.integration.mjs) · [响应丢失](../../tests/recovery.integration.mjs) |
| 改模板、金额或时间单位 | 总量和库存都对，收券人却错了 | 预期应独立维护。核对 99.99、100、100.01 元和跨日复购，还要核对等待到期前一秒与恰好到期 | [五笔原始数据](../../fixtures/five-orders.json) · [虚拟时间](../../tests/simulation.test.mjs) |
| 改模型提案或知识检索 | 模型返回成功却改错字段，或引用了不该看到的文本 | 先过滤权限与可外发范围，再校验指令所授权的值与图结构。确认时重查画布和修订。固定样本无法覆盖任意自然语言 | [局部编辑](../../tests/copilot/flexible.test.mjs) · [检索隔离](../../tests/copilot/retrieval.test.mjs) · [提案过期](../../tests/copilot/proposals.test.mjs) |
| 改登录、角色或体验复制 | 过期页面还在屏幕上，旧操作却被拒绝 | 后台轮询不会维持登录，服务端重新查权限。访客副本另有代次和过期规则。核对当前身份，重新读取后再操作 | [空闲续期](../../tests/session-idle.browser.mjs) · [撤权和复制](../../tests/scenarios/copy.test.mjs) · [重置](../../tests/scenarios/reset.test.mjs) |
| 升级旧开发库或使用历史镜像 | 入口存在但接口读不到所需表，或看不到新功能 | 比对代码、已注册迁移与镜像来源。先用隔离库复现，再按对应环境的升级指南处理。回退迁移可能删除数据 | [迁移登记](../../packages/database/src/index.ts) · [迁移回归](../../tests/migration.integration.mjs) · [本地开发](../local-development.md) |
| 数据量或团队规模增大 | 执行记录搜索漏掉旧单，工作台列表越来越重 | [执行列表](../../apps/api/src/records.ts)在服务端先取最多 100 条，[前端](../../apps/web/src/runs.tsx)才做关键词与状态过滤。[本人活动](../../apps/api/src/workflows.ts)当前全量返回。尚无大规模列表的性能结论 | 先缩小活动、修订、来源，核对原事件 ID。若要支持全历史检索，应一并定义筛选与分页一致性 |

## 接手下一次改动

在基线的 85 个提交中，按文件路径统计，`packages/database/src/index.ts` 出现在 17 个提交，`apps/web/src/workspace.tsx` 为 16 个，`packages/contracts/src/index.ts` 为 14 个。前两类常见工作分别是追加迁移或导出、调整工作台消费方式。修改频繁只提示值得优先核对，不能据此判定缺陷率。

```sh
git log --format='' --name-only d4a6d9f -- apps/ packages/ |
  grep -E '^(apps|packages)/.*\.(ts|tsx)$' | sort | uniq -c | sort -nr | head
git log --oneline d4a6d9f -- apps/web/src/workspace.tsx
git show --stat d4a6d9f
```

先从[功能地图](01-product.md)找到受影响的角色，再对照[模块依赖](05-dependencies.md)和[代码调用链](07-traces.md)寻找生产方与消费方。最后用[数据模型](06-data.md)明确需要保持不变的旧数据。历史[作品验收记录](../portfolio-acceptance.md)和[模型评测](../model-evaluation.md)各有版本与样本边界，新增模型或新规则需要各自的证据。
