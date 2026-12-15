# 控制审批、发布与版本回退

## Context

运营修改草稿后，已审批内容和等待中的旧任务仍须保持原语义。

## Goals / Non-Goals

复用审批状态机和事务思路，绑定不可变版本。仅连接演示事件源，不向真实客户发布。

## Decisions

- 草稿送审产生不可变快照，申请按 PENDING、APPROVED 或 REJECTED 流转。提交人不得审批本人申请，管理员也遵守。审批使用条件更新并在同事务追加审计。
- POST /api/workflows/{id}/submissions 提交。POST /api/approvals/{id}/decision 记录决定及驳回说明。POST /api/workflows/{id}/releases 只接受同活动已获批的目标快照。
- 工作流保存独立的当前发布指针。回退通过旧版复制新草稿，重新审批发布。实例在触发时绑定版本。新老版本使用稳定的活动限领键。

## Risks / Trade-offs

审批通过仅代表可发布。发布不是发券事件。避免双人竞态和修改草稿时误用旧决定。

## Migration Plan

新建审批、事件及发布记录。迁移历史记录时无法确认版本的资料只读。异常时暂停新事件，恢复已知有效发布指针，保留原审批证据。
