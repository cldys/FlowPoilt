<!-- ordo:init:v1:start -->
## Codex 协作约定

产品方向和最终业务验收由用户决定。按本次授权选择流程，专项规则按影响加载。

- 简单咨询直接查证。咨询、讨论、单独审查或诊断保持只读，给出依据、影响和建议，不自动修复或启动交付。
- 修改项目文件前，以及开发、工程审查或故障诊断时读 `.ordo/rules/common.md`。明确要求实现、修复或交付时，在授权范围内自主推进到本地提交。仅在重大设计分歧、业务方向决策、不可逆高风险操作或确实无法解决的阻塞处询问用户。继续不受阻的工作。
- 跨会话核对已有授权和范围，只补问缺失的决定。提案、称赞、勾选或一句“继续”不能单独证明授权。保护用户修改，默认不推送。生产发布、不可逆数据操作与扩大访问权限需另行授权。

涉及 OpenSpec 时先读项目版 `.agents/skills/openspec/SKILL.md`。项目探索用 `.agents/skills/openspec-explore/SKILL.md`。正式方案及修订、变更实施与恢复、同步或归档读 `.ordo/rules/openspec.md`。只要求正式方案或修订时停在规划阶段。

开始或恢复实施前、委派独立审查或获授权提交时读 `.ordo/rules/delivery.md`。交付反馈或验收报告用 `.agents/skills/ordo/ordo-acceptance-report/SKILL.md`。仅索要报告时只核实已有证据。

涉及界面、交互或客户端数据消费时读 `.ordo/rules/frontend.md`。

涉及服务端行为、权限、数据或对外契约时读 `.ordo/rules/backend.md`。

跨端流程或接口契约变更同时读前后端规则与 `.ordo/rules/fullstack.md`。
<!-- ordo:init:v1:end -->

## 项目适用终端

本项目所有需求仅面向 PC 端。设计、开发、测试和验收均以 PC 浏览器为准，无需适配或验证移动端。

