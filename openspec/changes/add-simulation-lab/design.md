# 建立仿真沙箱与逐单预检

## Context

两套规则可能都发两张券，却分别造成漏发与多发。预检需要独立的预期、受控时钟和逐笔证据。

## Goals / Non-Goals

为草稿和快照提供单步、批量和重跑。仿真与业务执行共享引擎，替换时间、外部服务与运行数据。

## Decisions

- POST /api/simulations 创建运行，使用 definitionSnapshot、initialState、events。人工确认的 expected 独立交给断言器。POST /api/simulations/{id}/advance 推进到下一事件或指定时刻。
- 每轮新建 runId 和独立账本。同一用例的多笔事件共享状态，不同用例互相隔离。相同时刻先应用传入的业务事件，再按稳定序号唤醒任务。时钟不能倒退。
- 按订单、用户、权益类型、金额、数量、路径和结束原因比较。保存快照、时钟、时间线、差异和节点链接。回放不重新计算外部动作。
- 每轮对应一份用例，simulation_runs 按所属流程限制访问。definition_snapshot、initial_state 和 events 固定不变，state 保存工作进度和轨迹。使用行锁与版本检查串行推进，过期请求返回冲突。expected 和 assertions 独立存储，仅在结束后评分。
- 编辑器复用当前画布做节点定位。历史配置在仿真面板展示，当前草稿保持可编辑。重跑从原输入生成新轮次，已完成轮次的回放仅读取报告。

## Risks / Trade-offs

如果从待测 DSL 推导预期，错误规则会自证正确。五笔样例的 expected 字段不提供给执行器。

## Migration Plan

新增仿真运行、用例和断言记录。按 runId 清理临时账本。回退时暂停新仿真，保留可读报告，不对演示数据做逆向补偿。
