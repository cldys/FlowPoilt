# Proposal

## Why

管理员需要日常更新约百篇 Markdown。单篇表单、同名重复索引和模糊的等待状态使批次难以核对，后台也缺少跨进程的资源控制。

## What Changes

- **BREAKING** 用单份或多份 Markdown、单个 ZIP 的预览和确认导入替代手填文本、名称和配置的接口与表单。新文档固定公开并用百炼，取消单篇大小、字符数和片段数限制。
- 识别相同内容和待替换项，逐篇切换成功版本，展示状态、批次进度、失败重试和删除操作。
- 所有批次共享默认四篇并发，后台持续调度，问答可独立处理。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `workspace-access` 的工作台知识库支持批量导入、管理和进度恢复。
- `marketing-copilot` 调整云端索引策略并保持引用和历史资料隔离。

## Impact

涉及 PC 工作台、上传和管理 API、共享契约、数据库迁移、Worker、ZIP 解析依赖、代理配置和测试。原有私有与本机资料维持原权限与外发边界，未启用百炼的环境禁用新增。
