# 实现可视化编辑器与版本化草稿

## Why

运营人员需要从空白或模板搭建营销逻辑，也要能解释一次 AI 修改具体影响了哪些节点。

## What Changes

- 可逆修改。把一次批量操作记为一个可撤销命令。
- 有效性与持久化。保护变量引用和分支结构，保留流程语义。
- 并发草稿。拒绝无提示覆盖较新的修订。

## Capabilities

### New Capabilities

- `workflow-editor` — 实现可视化编辑器与版本化草稿

### Modified Capabilities

本次不修改已归档的主规格。

## Impact

前置依赖为 `establish-project-foundation`。支持 7 类、14 个入口、动态配置和保存回显。首版只接受有向无环图，不支持循环、并行汇聚或子流程。

本目录记录目标行为。产品实现、验收和归档分别跟踪。
