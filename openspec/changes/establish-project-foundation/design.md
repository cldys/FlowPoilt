# 建立工程基础与资源权限

## Context

运营、审批人和访客需要不同的工作区。先定义身份和数据边界，让后续功能复用同一套校验。

## Goals / Non-Goals

交付能在隔离环境启动的 Web、API 和 Worker 骨架，以及登录和权限检查。暂不引入多租户计费。

## Decisions

- pnpm Workspace 和 Turborepo 管理 apps/web、apps/api、apps/worker。共享 contracts、database、config 包。先提供小规模的 Compose 依赖和启动健康检查。
- NestJS 负责 POST /api/auth/login、GET /api/me 和 GET /api/health。短时 JWT 只携带身份线索。每次按数据库最新激活状态、角色和资源归属授权。
- TypeORM 迁移创建用户、角色、权限、关系表和审计事件。初始化运营甲和丁、审批乙和丙、管理员。仅测试环境生成种子，凭证来自环境。拒绝把真实用户数据放入演示集。

## Risks / Trade-offs

仅隐藏菜单无法覆盖服务端接口。用两个互相独立的账号验证对象权限和角色撤销。

## Migration Plan

可参考已有 workflow-system 的登录、事务及测试设计。核对代码归属和表结构后按模块迁入。独立数据库验证 up/down，回退应用时保留审计表和历史备份。
