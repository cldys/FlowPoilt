## ADDED Requirements

### Requirement: 头像菜单中的个人操作记录

已登录用户必须（SHALL）能在 PC 工作台的头像菜单访问本人最近的操作，顶部一级导航不再列出操作记录。

#### Scenario: 从头像访问
- **WHEN** 用户打开头像菜单并选择「操作记录」
- **THEN** 页面仅展示本人最近 50 条操作，保留原有直达地址和退出登录能力。

#### Scenario: 放弃选择
- **WHEN** 用户按 Escape 或点击菜单外部
- **THEN** 菜单关闭且不跳转，按 Escape 后焦点回到触发按钮。
