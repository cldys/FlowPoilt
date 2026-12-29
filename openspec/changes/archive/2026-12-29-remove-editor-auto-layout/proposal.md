## Why

运营在画布上直接调整节点位置。工具栏的一键自动布局会移动已排好的节点，移除后可减少误操作，并保留手动调整的坐标。

## What Changes

- **BREAKING** 移除「自动布局」操作和专用计算依赖。
- 保留手动拖动、撤销重做、视图适配、模板和保存的坐标。

## Capabilities

### Modified Capabilities

- `workflow-editor` 保留手动布局和位置持久化，去掉自动布局。

## Impact

涉及 PC 流程编辑器、前端依赖和浏览器回归。现有流程无需迁移。
