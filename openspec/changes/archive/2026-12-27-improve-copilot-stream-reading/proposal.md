# Proposal

## Why

Copilot 将标题和强调符号原样显示在长回答中。用户回看时会被新内容拉到底部，完成时又跳回开头。

## What Changes

- 在 PC 助手中边生成边排版 Markdown，支持复制完整回答和代码块。
- 让用户决定是否跟随最新文字，提供回到底部的入口，普通回答结束时不强制定位。

## Capabilities

### Modified Capabilities

- `marketing-copilot` 新增流式回答阅读与滚动行为。

## Impact

仅涉及前端 Copilot 日志、Markdown 依赖和浏览器测试。保留现有面板布局、原文引用、失败恢复和预审、提案交互，沿用当前模型与消息接口。
