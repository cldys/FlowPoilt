# campaign-release Specification

## Purpose

为营销活动保留可核对的送审快照与审批决定。只有他人批准的准确修订可用于演示发布，新事件按当前发布版本运行，历史实例始终使用触发时的版本。

## Requirements
### Requirement: 职责分离

系统必须（SHALL）禁止自审并保证一次有效决定。

#### Scenario: 两个审批人竞争

- **WHEN** 通过和驳回同时到达
- **THEN** 只有一条有效决定和对应审计，另一方收到状态改变提示。

#### Scenario: 自审

- **WHEN** 管理员试图通过本人申请
- **THEN** 申请仍待审，无成功决定。

### Requirement: 快照发布

系统必须（SHALL）只允许发布获批的准确版本。

#### Scenario: 新稿未批

- **WHEN** v1 获批后尝试发布修改后的 v2
- **THEN** 拒绝 v2，不改现有指针。

#### Scenario: 等待中的旧任务

- **WHEN** 将 72 小时改成 24 小时并发布新版
- **THEN** 旧任务仍按 72 小时执行，新任务按 24 小时执行。
