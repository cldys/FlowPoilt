## Why

开发环境已配置两把密钥时，仍要另选启动命令并在上传时切换索引方式，才能体验百炼检索与 DeepSeek 引用回答。

## What Changes

- **BREAKING** 移除 `pnpm dev:models`，统一使用 `pnpm dev`。开发启动按各自密钥自动启用 DeepSeek 和百炼，保留显式配置的优先级。
- 启用百炼后，知识库新上传默认选择百炼并明示外发范围，管理员也可选本地索引。存量文档保持原有设置。

## Capabilities

### Modified Capabilities

- `portfolio-delivery` 统一开发启动命令与模型默认值。
- `marketing-copilot` 调整知识库上传时的索引选择与提示。

## Impact

涉及根脚本、API 和 Worker 共享的检索配置、PC 知识库表单与开发说明。云端调用可能外发数据并计费。沿用现有接口、文档授权和检索权限，无需迁移。
