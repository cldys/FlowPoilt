# 实现可视化编辑器与版本化草稿

## Context

运营人员需要从空白或模板搭建营销逻辑，也要能解释一次 AI 修改具体影响了哪些节点。

## Goals / Non-Goals

支持 7 类、14 个入口、动态配置和保存回显。首版只接受有向无环图，不支持循环、并行汇聚或子流程。

## Decisions

- WorkflowDefinition 包含 schemaVersion、nodes、edges。节点包含 id、type、config，连线含 source、sourcePort、target。layout 和 viewport 分开存。金额以整数分传递。
- 共享 Zod 协议和节点元数据，分别在浏览器和服务端注册视图与执行器。变量必须来自当前路径可用的上游，表达式仅允许字段引用、类型化比较和 AND/OR。
- React Flow 渲染，Zustand 保留编辑态，TanStack Query 管理远端资源。人工与 AI 复用同一批量命令、差异预览、撤销和重做。草稿保存提交 baseRevision，过期返回 409。
- POST /api/workflows 创建，GET /api/workflows/{id} 读取，PUT /api/workflows/{id}/draft 保存，POST /api/workflows/{id}/validate 校验。运行或送审时冻结快照。

## Risks / Trade-offs

保存草稿允许暂时断线，运行或送审前服务端必须再次校验。包含未知类型或不支持的协议版本时拒绝导入并保留原画布。

## Migration Plan

追加 workflows 与 workflow_versions，旧版只读。失败时恢复上一个草稿修订，不用旧版画布覆盖无法识别的配置。
