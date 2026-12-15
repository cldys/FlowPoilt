# 实现持久化执行引擎与模拟营销服务

## Context

同一订单可能多次到达，延时任务可能跨进程重启。必须用实际权益流水验证执行正确性。

## Goals / Non-Goals

共享执行器驱动分支、查询、等待、动作和结束。提供模拟用户、订单、优惠券、积分、消息及事件入口，不连接真实营销渠道。

## Decisions

- 入口 POST /api/events 按活动和事件去重。手动调用 POST /api/executions。发布入口在审批完成后接通，此阶段只用隔离测试快照。
- 按版本快照执行。记录 execution、node_execution、execution_event 与 outbox。事务提交后投递 BullMQ。Worker 认领带版本条件，超时可重新认领，重试复用动作键。
- 分别约束同事件、同节点动作和同活动业务限领。活动限领使用活动 ID、用户 ID 和权益规则标识，跨版本稳定。日限领增加本地自然日。库存扣减和发券流水同事务。
- WAITING、RETRYING 均持久化唤醒时刻。取消后迟到的任务核对终态。GET /api/executions/{id}/events 以 SSE 序号续传，回放只读取历史。

## Risks / Trade-offs

队列可能再次投递。核对最终流水和库存，避免把消息消费次数当作发券笔数。

## Migration Plan

新增执行与模拟业务表，独立测试故障恢复。回退先停新事件和任务认领，再保留 outbox、历史与幂等键，恢复兼容消费者。
