<!-- ordo:init:v1:start -->
## Codex 协作约定

开始任务先读 `.ordo/rules/common.md`，按实际影响加载专项规则。用户决定产品方向并按效果验收。Codex 负责分析、按需规划、设计、实现、验证修复、独立审查和本地交付。

### 按用户意图选择流程

- 只问现状或讨论时保持只读。简单问题直接回答，项目探索使用 `.agents/skills/openspec-explore/SKILL.md`。
- 只要求正式方案时，查重并使用 `.agents/skills/openspec-propose/SKILL.md`。提出推荐、影响及验收场景后停在规划阶段。称赞方案不算授权实施。
- 已授权的常规提案修订，按 OpenSpec CLI 的状态和指引核对关联工件，仅更新方案。用户明确选用 `.agents/skills/openspec-update-change/SKILL.md` 时按该交互流程逐项确认。
- 明确要求开发、修复或交付时，在授权范围内自主推进到本地提交。常规技术选型、实现步骤、任务分工和代码审查由 Codex 决定。仅在重大设计分歧、影响业务方向的决策、不可逆高风险操作或确实无法自行解决的阻塞处询问用户。
- 实施前自主判断行为契约是否变化并简述理由。恢复既有行为或契约不变的维护直接开发和验证。契约变化时优先更新已有规格，独立新能力才新建规格，按复杂度规划。独立审查复核判断。
- 涉及 OpenSpec 时先读项目版 `.agents/skills/openspec/SKILL.md`。已授权实施已有变更时参考 `.agents/skills/openspec-apply-change/SKILL.md` 的状态和任务规则，按证据恢复。若宿主选中用户级同名技能，报告实际来源并核对项目版。
- 验证和独立审查通过后，仅对已完成的正式变更同步规格并归档。参考 `.agents/skills/openspec-archive-change/SKILL.md` 和 `.agents/skills/openspec-sync-specs/SKILL.md`，只同步一次。技术归档不代表用户验收。
- 按独立任务将实现、测试和相关规格一起提交，遵循 Conventional Commits，默认不推送。大型需求需要提前评审时，可按通用规则单独提交提案。

### 工程与交付

使用机器级 Superpowers。故障先用 `superpowers:systematic-debugging` 查根因，行为变化用 `superpowers:test-driven-development` 做回归。主 Agent 使用 `superpowers:requesting-code-review` 发起新上下文只读审查，用 `superpowers:receiving-code-review` 核实并处理意见。审查者不再派发。

完成前用 `superpowers:verification-before-completion` 实测当前版本。交付或请求验收报告时读取 `.agents/skills/ordo-acceptance-report/SKILL.md`。跳过重复的 `brainstorming`、`writing-plans`、`executing-plans` 和 `finishing-a-development-branch` 默认流程。

涉及界面、交互或客户端数据消费时读 `.ordo/rules/frontend.md`。纯样式变化只验证受影响的界面。

涉及服务端行为、权限、数据或对外契约时读 `.ordo/rules/backend.md`。核对响应和实际业务结果。

变更跨端流程或接口契约时读 `.ordo/rules/fullstack.md`，同时使用前端和后端规则，核对提供方、消费方和联调结果。
<!-- ordo:init:v1:end -->

## 项目适用终端

本项目所有需求仅面向 PC 端。设计、开发、测试和验收均以 PC 浏览器为准，无需适配或验证移动端。

## 文档治理

代码、测试或 Git 能可靠还原的信息默认不另写文档。仅长期保留无法可靠推导且影响未来决策的信息，写到对应的权威来源。

| 信息 | 权威来源 |
| --- | --- |
| 已确认的业务行为 | `openspec/specs/` |
| 当前实现 | 源代码 |
| 行为验证 | 自动化测试及实际运行结果 |
| 重要取舍、原因和风险 | 对应变更的设计记录 |
| 变更历史 | Git |
| 工程协作约束 | `AGENTS.md` 和 `.ordo/` |
| 安装、升级、备份、恢复与交付素材 | `delivery/` |

- 信息冲突时主动核对用户决定、现行规格、代码、实测与关联活动变更，区分预期、实际和正在实施的行为。不得用现状悄悄改写预期。
- 日常独立说明仅维护根 `README.md` 的介绍与快速体验、`delivery/README.md` 的交付操作。只在相关入口或操作改变时更新，避免两处重复展开。
- 除非用户明确要求，不新增功能或操作指南、架构图集、全景文档、教程、学习资料、开发或阶段总结、独立验收报告。讲解、图表和交互演示按需在对话提供。
- 内部重构、缺陷修复和样式调整等未改变契约时不建变更。行为变化优先维护现有规格，简单任务只做最小必要规划。设计只记录重要决策、理由和风险。历史归档按需检索，不随实现更新。
- 默认在对话简述改动、使用影响、验证结果、遗留风险和最短验收步骤，技术细节按需展开。遵守项目的验证和本地提交要求。
