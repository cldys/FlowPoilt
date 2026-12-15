# 控制审批、发布与版本回退

## Why

运营修改草稿后，已审批内容和等待中的旧任务仍须保持原语义。

## What Changes

- 职责分离。禁止自审并保证一次有效决定。
- 快照发布。只允许发布获批的准确版本。

## Capabilities

### New Capabilities

- `campaign-release` — 控制审批、发布与版本回退

### Modified Capabilities

本次不修改已归档的主规格。

## Impact

前置依赖为 `establish-project-foundation`、`add-workflow-runtime`。复用审批状态机和事务思路，绑定不可变版本。仅连接演示事件源，不向真实客户发布。

本目录记录目标行为。产品实现、验收和归档分别跟踪。
