# 完成独立部署、评测与作品验收

## Why

交付时需要可复现的安装和演示路径，以及实际运行的测试证据。

## What Changes

- 可重建演示。支持全新安装和没有模型凭证的基本体验。
- 可核验报告。按测试编号报告真实结果，区分失败和未执行。

## Capabilities

### New Capabilities

- `portfolio-delivery` — 完成独立部署、评测与作品验收

### Modified Capabilities

本次不修改已归档的主规格。

## Impact

前置依赖为 `add-approval-release`、`add-scenario-center`。目标为一台机器的 Docker Compose 部署和可离线查阅的报告。实际公开发布需单独授权。

本目录记录目标行为。产品实现、验收和归档分别跟踪。
