<!-- ordo:init:v1:start -->
## Codex 协作约定

用户决定产品方向并按效果验收。Ordo 界定执行范围，OpenSpec 管理需求和任务状态，机器级 Superpowers 提供工程方法。流程重叠时按本项目约定执行。主 Agent 决定是否并行，统一管理任务、最终审查和提交。默认不叠加 `brainstorming`、`writing-plans`、`executing-plans`、`subagent-driven-development` 或 `finishing-a-development-branch` 的整套编排。

### 按意图加载

- 仅咨询、讨论、审查、分析或诊断时保持只读，按需说明事实、问题、影响和建议，未经授权不修复或交付。简单问题直接回答，项目探索用 `.agents/skills/openspec-explore/SKILL.md`。
- 开发和工程审查读 `.ordo/rules/common.md`。实施前判断行为契约是否变化，简述理由和规划深度。契约不变直接开发，变化时先规划。
- 涉及 OpenSpec 先读项目版 `.agents/skills/openspec/SKILL.md`。正式变更读 `.ordo/rules/openspec.md`。只要求正式方案或修订时停在规划阶段，称赞方案不算授权。跨会话核对可追溯的授权，不能仅凭提案、勾选或“继续”推定。
- 明确要求开发、修复或交付时，动手前读 `.ordo/rules/delivery.md`，在授权范围内自主推进到本地提交。仅遇重大设计分歧、业务方向决策、不可逆高风险操作或确实无法解决的阻塞时询问，继续不受阻的工作。实施授权不含生产发布、不可逆数据操作或扩大权限。
- 验证、独立审查及必要归档通过后，按可独立理解、验证和回退的结果提交，保护用户已有修改，默认不推送。交付或索要验收报告时使用 `.agents/skills/ordo-acceptance-report/SKILL.md`，仅索要报告时只核实已有证据。

涉及界面、交互或客户端数据消费时读 `.ordo/rules/frontend.md`。纯样式变化只验证受影响的界面。

涉及服务端行为、权限、数据或对外契约时读 `.ordo/rules/backend.md`。核对响应和实际业务结果。

变更跨端流程或接口契约时读 `.ordo/rules/fullstack.md`，按交付范围结合前端和后端规则。
<!-- ordo:init:v1:end -->

## 项目适用终端

本项目所有需求仅面向 PC 端。设计、开发、测试和验收均以 PC 浏览器为准，无需适配或验证移动端。

