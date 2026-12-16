# FlowPilot 架构图集

[离线阅读页](index.html) · [返回项目首页](../../README.md)

下载仓库后用浏览器打开 `index.html`，用左右方向键切换视图，点击图面放大局部。每张 SVG 都是可独立使用的矢量源文件。以下按 2026 年 12 月 16 日仓库中的实现和部署配置绘制。

| 想了解的问题 | 对应视图 | 实现入口 |
| --- | --- | --- |
| 用户请求进入系统后，谁负责执行？ | [01 系统总体](#system) | [前端入口](../../apps/web/src/main.tsx) · [API 模块](../../apps/api/src/app.ts) · [Worker](../../apps/worker/src/main.ts) |
| 哪些代码由仿真和持久化执行共用？ | [02 技术](#technology) | [协议](../../packages/contracts/src/index.ts) · [单步引擎](../../packages/workflow-engine/src/index.ts) · [队列](../../apps/worker/src/runtime.ts) |
| 从体验场景到演示发布，需要经过哪些人？ | [03 应用](#application) | [另存草稿](../../apps/api/src/scenarios/copy.ts) · [仿真](../../apps/api/src/simulations.ts) · [审批发布](../../apps/api/src/approvals.ts) |
| 助手能修改什么，哪一步必须确认？ | [04 AI Agent](#agent) | [会话与工具](../../apps/api/src/copilot.ts) · [提案](../../apps/api/src/proposals.ts) · [运行时 AI](../../packages/database/src/runtime/ai.ts) |
| 哪些原文能发到云端，回答从哪里来？ | [05 RAG 检索](#rag) | [上传与访问](../../apps/api/src/knowledge.ts) · [索引与召回](../../packages/database/src/knowledge.ts) · [百炼](../../packages/database/src/dashscope.ts) |
| 演示版开放哪些端口，依赖如何启动？ | [06 部署](#deployment) | [演示 Compose](../../delivery/compose.yaml) · [Nginx](../../delivery/nginx.conf) · [启动配置](../../delivery/boot.cjs) · [开发 Compose](../../compose.yaml) |

<a id="system"></a>

## 01　系统总体架构图

![React 前端经 REST 和 SSE 连接 API，仿真在 API 进程内运行，持久化执行交由独立 Worker](01-system.svg)

[场景中心](../scenarios.md)在每个身份的副本中推进事件。工作台仿真也使用虚拟时钟，每轮拥有独立账本。测试执行与发布演示由 Worker 推进，两者共享个人演示账本。

<a id="technology"></a>

## 02　技术架构图

![三个应用和五个共享包，以及从 PostgreSQL 到 BullMQ 的任务投递路径](02-technology.svg)

[仿真引擎](../../packages/simulation-engine/src/index.ts)与[持久化执行器](../../packages/database/src/runtime/advance.ts)都加载单步引擎。数据库在事务中保存执行进度和下一步待投递记录。[投递器](../../packages/database/src/runtime/outbox.ts)按租约领取到期记录，Worker 负责将任务交给 BullMQ 并消费，消费时再次核对版本。

<a id="application"></a>

## 03　应用架构图

![从场景副本到编排、送审和发布，工作台仿真与保存后的测试执行各有入口](03-application.svg)

在[五笔订单样例](../../fixtures/five-orders.json)中，错误规则和正确规则都发出两张券。逐单比对才能发现 O03 漏发和 O05 多发。修复后应由 O03、O04 各领一张。发布修订后仍需新事件才会创建执行，详见[审批与演示发布](../approval-release.md)。

<a id="agent"></a>

## 04　AI Agent 架构图

![Copilot 的四类工具、人工确认与另行运行的分类和文案节点](04-agent.svg)

[规则预审](../../apps/api/src/review.ts)可读取与当前画布匹配的已完成报告。模型预审与确定性规则对差异字段有分歧时，服务端不生成修复提案。业务结论来自[独立断言](../../packages/simulation-engine/src/assertions.ts)。场景 S05 使用[预置纠错](../../apps/api/src/scenarios/correction.ts)，仿真和历史回放不请求模型。

<a id="rag"></a>

## 05　RAG 知识检索架构图

![文档分块与权限过滤、全文及向量双路召回、授权云端重排和原句引用](05-rag.svg)

具备编排权限的成员可读工作区公开文档，私有文档仅上传者仍具管理权限时可读。文档可见性和外发授权分开设置。启用百炼且存在可见的云端文档时，问题向量化后分组检索。只有授权组参加云端重排。DeepSeek 启用且首条证据来自云端重排时，模型仅从已有的云端证据中选择原句编号。见[检索隔离测试](../../tests/copilot/retrieval.test.mjs)。

<a id="deployment"></a>

## 06　部署架构图

![本机演示 Compose 的回环入口、内部网络、套接字、存储卷和健康检查依赖](06-deployment.svg)

[单机演示版](../../delivery/README.md)的入口默认为 `127.0.0.1:58179`。数据库的 `data` 与 `documents` 卷需配套保留，`socket` 卷供进程共享套接字。演示版关闭外部模型。[本地开发版](../local-development.md)由宿主机运行三个应用，按[模型配置](../copilot.md)选择可选服务。

## 维护图集

直接编辑对应 SVG 的图形、连线和文字。各页采用 1600 × 900 画布，配置了标题、描述和命名分组。同步核对本页、阅读页中的业务例子及引用链接。用浏览器打印阅读页，选择保存为 PDF 并使用页面设置的纸张大小，确认每图一页，更新 PDF 时保留六个视图的书签。
