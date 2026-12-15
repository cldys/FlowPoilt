# 构建 AI 助手、知识库与规则预检

## Why

运营需要把自然语言转为可编辑的流程，也需要知道模型改了什么、引用了什么以及为何某笔订单出错。

## What Changes

- 人工确认的编辑。只在确认后执行合法的整体命令。
- 有据可查的回答。严格限制检索范围并允许追溯来源。
- 预检与运行约束。分别验证预审建议和运行时节点结果。

## Capabilities

### New Capabilities

- `marketing-copilot` — 构建 AI 助手、知识库与规则预检

### Modified Capabilities

本次不修改已归档的主规格。

## Impact

前置依赖为 `add-workflow-editor`、`add-simulation-lab`。提供画布助手、运行中 AI 节点和有来源的知识回答。AI 预审只给建议，不能代替审批、业务断言或实际发放。

本目录记录目标行为。产品实现、验收和归档分别跟踪。
