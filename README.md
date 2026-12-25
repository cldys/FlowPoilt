# FlowPilot 智能营销流程编排与仿真平台

**两张券都发对人了吗？** 登录工作台，从「会员满额礼」开始。在同一批五笔合成订单中改变金额边界和限领周期，观察仿真预检怎样发现漏发和多发。整个过程可以离线完成。

[工作台操作视频](docs/media/flowpilot-demo.mp4)　[三分钟操作指南](docs/portfolio.md)　[安装与恢复](delivery/README.md)　[验收目录](docs/acceptance.md)　[历史验收记录](docs/portfolio-acceptance.md)　[运行复测](docs/portfolio-metrics.md)　[模型证据](docs/portfolio-models.md)

**本机演示版**　运行 `bash delivery/local.sh start`，首次启动后用 `bash delivery/local.sh seed` 初始化账号。打开[登录页](http://127.0.0.1:58179/)，用 `operator-a@flowpilot.test` 和初始化时设置的演示密码登录。

**接手项目**　从[项目全景指南](docs/project-atlas/README.md)开始。跟着五笔订单认识产品、领域和流程，再从界面追到模块、数据与调用链，最后用设计决策和风险清单判断改动影响。

**本地开发版**　已支持登录、权限校验、私有草稿、可视化流程编排、修订冲突处理、个人操作记录、活动时间线、持久化执行、智能业务预检、虚拟时钟仿真、只读回放、Copilot 编排提案、知识库、规则预审、审批与演示发布，提供五个可编辑的业务流程模板。[审批与回放指南](docs/approval-release.md)　[启动与测试指南](docs/local-development.md)　[编辑器操作指南](docs/editor.md)　[运行时指南](docs/runtime.md)　[仿真预检指南](docs/simulation.md)　[Copilot 操作与评测指南](docs/copilot.md)

使用 Node.js 24+、pnpm 11.4.0 和 Docker Compose。已有数据库请先阅读[升级与备份说明](docs/local-development.md)，新环境可在仓库根目录运行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm env:local
pnpm infra:up
pnpm db:migrate
pnpm db:seed
pnpm dev
```

打开[开发版登录页](http://127.0.0.1:5187/)，使用 `operator-a@flowpilot.test`，另开终端运行 `pnpm demo:password` 读取本机初始密码。选择「会员满额礼」并点「保存并编排」。已有草稿也可从「编排流程」进入画布，预览并套用模板。

**体验智能预检**　在画布点「仿真预检」→「智能生成用例」，核对原文。用「本地生成」检查会员满额礼的 8 笔订单，或已配置模型时用「AI 生成」设计自定义活动的风险用例。检查表格中的事件和预期后，点「使用候选用例」→「确认并运行」。发布后可在[执行中心](http://127.0.0.1:5187/#/executions)发送演示事件并追踪结果。

**体验五笔订单预检**　在「会员满额礼」画布中，将金额条件改成严格大于 100 元，限领改成每天一次。保持原文不变，打开「仿真预检」，选择预置的五笔订单并「确认并运行」。即使总计发出两张券，报告仍会指出 O03 漏发、O05 多发。点错单可定位节点。

**纠错和复测**　点击「AI 预审本轮」，核对原文后选择「开始预审」，确认应用两项预置建议。也可以手动把条件恢复为「≥」和「活动期间每人一次」。点「按当前画布重跑」，应有 5 笔符合预期，U03、U04 各得一张券，库存剩余 8 张。旧报告保留原判定。

**体验发布与回放**　用没有测试发券记录的新活动完成预检，保存后回工作台点「提交审批」并确认。另一个审批账号从「待我审批」点「去审批」，核对送审版本后通过。原运营刷新活动，点「发布活动」并确认，再从执行中心逐笔发送五个演示订单。按活动和修订筛选，确认只给 O03、O04 发券，回放 O05 查看次日限领。详见[审批与演示发布](docs/approval-release.md)。

**体验编排助手**　打开空白流程，点击「Copilot」和「生成会员满额礼」。发送后预览差异，确认应用。再输入「只把金额门槛调到 150 元」，可以拒绝，也可确认后一次撤销。预置演示无需模型。知识库默认本地检索。如需真实模型，在开发库迁移后使用 `pnpm dev:models`。Copilot 可选 DeepSeek，管理员上传时可选百炼向量与重排。真实请求可能计费，详见[配置与数据范围](docs/copilot.md)。

**完整产品目标**　运营人员输入一段营销规则，得到可编辑的流程。发布前，系统用模拟用户和订单实际运行流程，按人、按单核对奖励，指出偏差发生在哪个节点。运营人员修正并复测后，由另一人审批指定版本。获批后由运营发布，在执行中心查看模拟事件的处理结果。

[验收用例](docs/acceptance.md)　[五笔订单数据](fixtures/five-orders.json)　[AI 开发与提交规范](AGENTS.md)

## 1. 最值得演示的三分钟

**同样发出两张券，为什么有一个人没收到，另一个人收到了两次？** 从这个问题开始，第一次接触产品的人也能看懂仿真、纠错和复测的价值。

| 时间 | 演示动作 | 观众能核对的证据 |
|---|---|---|
| 0:00 至 0:30 | 从「会员满额礼」创建草稿。保留原文，把画布的条件改成「> 100 元」、限领改为每天一次。 | 只有会员单笔实付满 100 元才获 20 元券，活动期间每人限一次。 |
| 0:30 至 1:10 | 在「仿真预检」中确认并运行预置的五笔订单。 | 库存由 10 变成 8，却只有 3 笔符合预期。 |
| 1:10 至 2:00 | 点 O03 和 O05，画布定位判断与发券节点。 | 实际条件是严格大于 100 元，且每天可以领取一次。 |
| 2:00 至 2:35 | 点「AI 预审本轮」并开始预审。查看差异，确认应用或手改这两项。 | 同一条需求、同一批数据、同一套独立预期。拒绝提案时画布不变。 |
| 2:35 至 3:00 | 从相同的初始状态重跑，对比前后两轮。 | 5 笔全部符合预期，U03、U04 各获得 1 张。可回放第一次的错误路径。 |

| 订单 | 用户 | 会员 | 实付 | 正确结果 | 手动改错后 |
|---|---|---|---:|---|---|
| O01 | U01 | 否 | 200.00 元 | 不发 | 不发 |
| O02 | U02 | 是 | 99.99 元 | 不发 | 不发 |
| O03 | U03 | 是 | 100.00 元 | 发 1 张 | 漏发 |
| O04 | U04 | 是 | 100.01 元 | 发 1 张 | 发 1 张 |
| O05 | U04，次日 | 是 | 120.00 元 | 不再发 | 多发 1 张 |

每轮仿真使用独立的库存和账本。确认预审建议只会修改画布，修复后要再次运行仿真并保存，通过另一人的审批后才能发布。

## 2. 角色与功能

| 角色 | 可完成的工作 | 边界 |
|---|---|---|
| 运营人员 | 创建活动、复用模板、AI 辅助编辑、仿真、提交审批、发布获批版本、查看本人活动执行 | 不能自行批准，不能直接发布改过的未审批版本 |
| 审批人员 | 阅读不可变快照、对比版本和仿真报告、批准或说明驳回理由 | 不能代替运营修改送审内容 |
| 管理员 | 管理角色、文档可见性、模型配置、用量与审计 | 仍受禁止自审和数据权限约束 |

### 产品页面

| 入口 | 主要交互 |
|---|---|
| 营销工作台 | 从模板开始，按名称、规则和状态筛选本人活动，查看审批任务和操作记录。 |
| 营销工作流 | 新建、模板、复制、导入导出、草稿修订、版本差异与恢复。 |
| 流程编辑器 | 左侧节点库，中间画布，右侧属性或 Copilot，下方仿真结果与执行时间线。支持变量引用、撤销、重做、自动布局和错误定位。 |
| 仿真预检 | 编辑用例、确认规则、推进时间、单步调试、批量运行、逐项断言、比较两轮报告。 |
| 审批中心 | 我的申请、待审列表、版本快照、审批意见、发布及历史记录。 |
| 执行中心 | 按活动、版本、用户、订单筛选。查看输入输出、耗时、失败原因、取消、重试及历史回放。 |
| 演示业务数据 | 用户、订单、券模板与库存、券流水、积分流水、消息记录、注册和支付事件模拟器。 |
| 知识库与系统管理 | 文档处理、引用测试、用户权限、操作审计、模型配置、调用次数与成本记录。 |

## 3. 五个业务流程模板

在工作台选择模板即可新建草稿，在已有活动的流程编辑器中也可预览并套用模板。打开「仿真预检」核对对应的预置用例。

| 模板 | 触发和业务规则 | 预检时看什么 |
|---|---|---|
| 新用户注册转化 | 注册发 20 元券，等待 72 小时后重新查单 | 已支付赠 100 积分，未支付只提醒一次 |
| 会员满额礼 | 会员单笔实付满 100 元发 20 元券，每人活动期间限领一次 | 五笔订单中，仅 O03、O04 发券 |
| 会员分层营销 | 手动触发，先检查会员身份，再按等级分配券额 | 非会员不领券，LV2 至 LV5 依次领 10、50、50、100 元券 |
| 沉睡用户召回 | 手动触发，超过 30 天未登录才发送模拟提醒，7 天后复查 | 整 30 天不触达，复查区分已召回与未召回 |
| 组合权益发放 | 手动触发，发券成功后赠积分并发送模拟短信 | 同一用户获得 1 张 20 元券、100 积分和 1 条短信。已领取或库存不足时跳过积分和短信 |

**升级提醒**　现有草稿和已发布版本保留原定义。使用旧版分层模板创建过活动的运营人员，请复核等级判断之前是否已排除非会员。修改后重新预检、保存、送审和发布。见[模板操作](docs/editor.md)及[升级说明](docs/local-development.md)。

## 4. 最终应用架构

[六张架构图](docs/architecture/README.md)　[本地离线阅读页](docs/architecture/index.html)

从系统总体图看两条运行路径，再分别查看技术、应用、AI Agent、RAG 检索与部署。下载仓库后用浏览器打开离线阅读页，可用左右方向键切图。

采用 React 前端、NestJS 模块化单体与独立 Worker。Web、API、Worker 是三个应用。编辑器、AI 工具、仿真和执行共享一套领域协议，避免分别解释相同业务规则。

```mermaid
flowchart TB
    Operator["运营 / 审批 / 管理员"] --> Web["工作台 / 流程编辑器 / 审批与执行中心"]
    Web <-->|REST + SSE| API["Nginx / NestJS API / 身份与资源权限"]
    API --> Flow["工作流 / 版本 / 审批发布"]
    API --> AI["Copilot / 工具校验 / RAG"]
    API --> Runs["执行与仿真管理"]
    Flow --> Runs
    AI -->|待确认的修改| Web
    AI --> Model["LLM / Embedding"]
    AI --> DB[("PostgreSQL + pgvector")]
    Flow --> DB
    Runs -->|事务记录与待投递事件| DB
    DB --> Dispatcher["待投递事件处理器"]
    Dispatcher --> Queue["Redis + BullMQ"]
    Queue --> Worker["Worker"]
    Runs -->|仿真| Engine["共享工作流引擎"]
    Worker -->|持久化执行| Engine
    Worker --> AI
    Engine --> Sim["仿真 / 虚拟时间 / 个人沙箱"]
    Engine --> Live["已发布版本 / 实时时钟 / 演示业务服务"]
    Sim --> Diff["独立断言 / 节点差异 / 报告"]
    Diff --> DB
    Live --> DB
    DB -->|持久化运行事件| API
```

| 层 | 选型与职责 |
|---|---|
| 前端 | React、TypeScript、Vite、React Router、React Flow、ELK.js、Zustand、TanStack Query、Zod 和 CSS。 |
| 应用服务 | NestJS、TypeORM、JWT、RBAC 和资源归属。REST 处理命令，SSE 传输 AI 回复与执行事件。 |
| 运行与存储 | PostgreSQL 保存事实和历史，pgvector 保存文档向量。Redis 与 BullMQ 负责队列，PostgreSQL 记录到期时间和投递状态。作品版将知识表放在独立卷。 |
| AI 服务 | DeepSeek、本地兼容网关、结构化输出、受控工具调用、百炼向量与重排、全文检索、引用和用量统计。 |
| 工程交付 | pnpm Workspace、Turborepo、Node.js Test Runner、Playwright、Docker Compose、Nginx、GitHub Actions。 |

三个应用位于 `apps/web`、`apps/api` 和 `apps/worker`。共享包包括 contracts、workflow-engine、simulation-engine、database 和 config。浏览器只能引用安全协议和表现层数据。独立预期、服务端工具、密钥和数据库连接留在服务端。

### 节点与执行

| 类型 | 14 个可选入口 | 关键约束 |
|---|---|---|
| 触发 | 用户注册、订单支付成功、手动触发 | 每次运行有可追溯的事件标识 |
| 条件 | 条件判断 | 支持嵌套 AND/OR 和明确的真假出口 |
| 时间 | 延时等待、等待至指定时间 | 业务时区为 Asia/Shanghai，仿真可推进时间 |
| 数据 | 查询用户信息、查询订单信息 | 在节点实际执行时取数，保留当时结果 |
| 营销动作 | 发放优惠券、赠送积分、发送短信 | 使用模拟服务，按动作防重并核对业务限制 |
| AI | 文案生成、智能分类 | 结构、类别、长度等约束由程序校验 |
| 结束 | 流程结束 | 区分已发放、未达标、已领取等正常原因和实际执行错误 |

1. **编辑**。DSL 记录协议版本、节点、配置和带出口的连线。坐标与视口独立保存。禁止环路、断路、缺失出口、非法字段和无效变量。金额以整数分存储，页面显示元。
2. **AI**。读取当前草稿、节点定义和可见知识，返回带基准修订的变更提案。确认后整批应用，一次撤销。AI 不直接审批、发布或发券。模型提出的测试预期需人工确认或来自独立固定样例。
3. **审批**。草稿送审时冻结版本。通过和驳回使用条件更新，与审计同事务。驳回后生成新版本重提。恢复旧版本也需新审批。发布只切换新事件的入口版本。
4. **执行**。实例经历待运行、运行中、等待或重试，最终成功、失败或取消。数据库事务写状态与待投递事件，Worker 基于持久化记录恢复。区分事件去重、动作防重和整个活动限领。回放不产生业务动作。
5. **隔离**。仿真与发布共享执行器，使用不同的时钟和业务账本。服务端核对活动归属，推进仿真时检查运行编号与进度版本。生产短信、真实发券、微服务拆分、多人协同、循环与并行汇聚不纳入首版。

## 5. OpenSpec 交付路线

采用 `spec-driven`。生效要求见[工作区与权限](openspec/specs/workspace-access/spec.md)、[流程编辑器](openspec/specs/workflow-editor/spec.md)、[持久化运行时](openspec/specs/workflow-runtime/spec.md)、[仿真与逐单预检](openspec/specs/simulation-lab/spec.md)、[编排助手与知识库](openspec/specs/marketing-copilot/spec.md)、[审批与发布](openspec/specs/campaign-release/spec.md)和[部署与作品验收](openspec/specs/portfolio-delivery/spec.md)。下表按当前能力列出初始提案和对应的验收重点，沿用原归档阶段编号。

| 阶段 | 交付结果 | 依赖 | OpenSpec 提案 | 实现清单 | 通过条件 |
|---|---|---|---|---|---|
| 01 | 工程与资源权限 | 无 | [establish-project-foundation](openspec/changes/archive/2026-12-15-establish-project-foundation/proposal.md) | [5 项](openspec/changes/archive/2026-12-15-establish-project-foundation/tasks.md) | 空库启动，角色撤销立即生效 |
| 02 | 流程编辑器 | 01 | [add-workflow-editor](openspec/changes/archive/2026-12-15-add-workflow-editor/proposal.md) | [5 项](openspec/changes/archive/2026-12-15-add-workflow-editor/tasks.md) | 从空白画布搭建新人流程，保存后重开 |
| 03 | 持久化执行与模拟服务 | 02 | [add-workflow-runtime](openspec/changes/archive/2026-12-15-add-workflow-runtime/proposal.md) | [5 项](openspec/changes/archive/2026-12-15-add-workflow-runtime/tasks.md) | 重复投递、并发发券、超时重试与重启恢复 |
| 04 | 仿真与逐单预检 | 03 | [add-simulation-lab](openspec/changes/archive/2026-12-15-add-simulation-lab/proposal.md) | [4 项](openspec/changes/archive/2026-12-15-add-simulation-lab/tasks.md) | 五笔订单先检出两处偏差，改对后全部符合预期 |
| 05 | AI 助手、运行节点与知识库 | 02、04 | [add-ai-copilot](openspec/changes/archive/2026-12-15-add-ai-copilot/proposal.md) | [5 项](openspec/changes/archive/2026-12-15-add-ai-copilot/tasks.md) | 生成、预览、撤销、引用溯源和无效输出保护 |
| 06 | 审批发布与版本管理 | 01、03 | [add-approval-release](openspec/changes/archive/2026-12-15-add-approval-release/proposal.md) | [4 项](openspec/changes/archive/2026-12-15-add-approval-release/tasks.md) | 禁止自审，老实例不切换版本，审批只对快照生效 |
| 08 | 部署与作品验收 | 06 | [prepare-portfolio-delivery](openspec/changes/archive/2026-12-15-prepare-portfolio-delivery/proposal.md) | [5 项](openspec/changes/archive/2026-12-15-prepare-portfolio-delivery/tasks.md) | 从空环境部署，完成回归和演示材料 |

**当前可演示版本**支持手工或借助 Copilot 定位和修复错单。阶段 05 已通过[真实模型三轮评测与用量对账](docs/model-evaluation.md)，[五项任务已归档](openspec/changes/archive/2026-12-15-add-ai-copilot/tasks.md)。阶段 06 已支持审批发布、版本恢复和逐单回放。阶段 08 已完成本地交付和[逐项验证记录](docs/portfolio-acceptance.md)。真实模型局部修改准确率与人工产品签收仍待补充。

可以借鉴既有 workflow-system 的登录、条件更新和审批事务实践。角色授权、对象归属与流程版本绑定需要单独实现。本仓库没有直接修改既有系统。

## 6. AI 自主拆分与 Git 提交

授权范围、拆分方式、消息格式和提交边界以 [AGENTS.md](AGENTS.md) 为准。获得实现授权后，AI 选择依赖已满足的任务，完成一个能独立验证、解释和回退的结果就自主提交。无需按前端和后端拆开同一功能，也无需合并互不相关的工作。

例如，调整预检时把编辑器交互、仿真接口、逐单断言、回归测试和对应规格放在同一提交里。

```text
feat(preflight): 支持逐单定位异常并按原用例复测
```

提交遵守 Conventional Commits 1.0.0 与项目中文约定。仅实际关联变更才列出 Refs。AI 预审范围用 ai-review。提交哈希写入交付报告，避免为了哈希再次修改项目文件。

在本仓库根目录可检查方案状态。

```sh
openspec list
openspec list --specs
openspec show simulation-lab --type spec
openspec validate --all --strict --no-interactive
git log --oneline
```

## 7. 测试和交付标准

- [完整验收目录](docs/acceptance.md)共 64 条用例，其中 P0 有 44 条，P1 有 20 条。建议发布演示版前全部 P0 通过，P1 未通过项逐项说明影响。
- **产品验收**。走完 T01 至 T08。用第二个账号审批，再由活动作者发布。核对逐单权益流水、节点回放、重复事件、并发、重启恢复及账号隔离。
- **AI 评测**。固定输入和真实模型测试分开记录。可解析不等于业务正确，单列生成正确率、局部修改准确率、误报、漏报、模型版本、耗时与用量。
- **交付物**。[作品指南](docs/portfolio.md)包含本机入口、安装方式、纠错演示、架构说明、测试结果和已知限制。只把实测数据放进简历。
- **当前边界**。工程基础、资源权限、编排、执行、仿真测试及 AI 辅助功能见各模块指南。后续能力以各变更清单和实际测试记录为准。
