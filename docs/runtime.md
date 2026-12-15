# 运行时开发与验收

## 图解析和单步调度

`@flowpilot/workflow-engine` 只依赖共享协议。传入可信修订里的 `definition`，调用 `compileWorkflow` 建立独立的节点和出口索引。配置、图结构和引用作用域必须通过校验。入口为 `entry`，之后由调度方保管当前节点和已完成节点的输出。

`step(nodeId, outputs)` 返回当前步骤。条件返回 advance、判断结果及唯一出口。结束返回 end、结束原因和空后继。其他节点返回 request，调用方按解析后的配置处理，再用第三个参数 `{nodeId, output}` 完成本步。返回值包含本步实际引用的变量。输出须符合注册表，金额为整数分。只做一次文本插值。缺失输入或结果不匹配时抛出 EngineError，不推进游标。

运行 `pnpm test` 核对会员实付 100 元和 99.99 元分别进入发券与未达标出口。纯引擎无需迁移，回退时一并撤回调用方与包引用。

## 隔离测试事件与账本

运行 `pnpm db:migrate`，新库再运行 `pnpm db:seed`。每个本地账号独立拥有 U01 非会员及 U02 至 U05 四名对应等级的会员。运营员只能对自己的流程和演示用户操作。本阶段使用保存的修订作为不可变测试快照，真实营销渠道和发布入口保持关闭。

- `POST /api/events` 使用 workflowId、revision、userId、eventId 和 type。user.registered 对应注册，order.paid 还需 orderId、paidAmountFen。可传带时区的 occurredAt。手动流程用 `POST /api/executions` 和 manual 类型。同活动同事件号只关联一次执行，重复请求返回已有编号。事件内容冲突、订单金额冲突或无效图拒绝入库。
- `GET /api/demo` 读取个人客户与活动库存。可用 `PUT /api/demo/customers` 设置 userId、name、isMember、level 和可选 lastLogin。用 `POST /api/demo/orders` 记录 userId、orderId、paidAmountFen，供等待中订单查询。用 `PUT /api/demo/inventory` 设置 workflowId、template、remaining。
- 每个活动的每种券模板默认 10 张。券模板标识同一活动的权益规则，跨修订生效。按日限领使用事件的上海自然日，按订单限领在非支付触发中用事件编号。库存与成功流水一起提交。短信和积分仅写演示账本。文案用预置文本，分类用第一个候选项，均带预置标识。
- 启动执行后，单步认领按执行版本锁定，仅处理已到期步骤。测试用 `tests/runtime.integration.mjs` 验证 B01 至 B08、R01 至 R03 的数据规则。B07、B08 在隔离修订上验证，正式发布由阶段 06 负责。

迁移会新增模拟业务与执行表。回退前停事件入口和消费者，备份相关表和幂等键。保留数据库里的历史，先回退应用。在可丢弃的隔离库才直接撤销迁移。

## 消息补投

每次事务新增执行或推进版本，数据库触发器同时完成旧待投递记录并为可执行的下一步创建新记录。迁移为存量未完成实例补齐待投递记录。Worker 使用短事务分批认领到期任务，队列仅传执行编号和版本。队列命名包含数据库名，测试库与开发库隔离。每步执行会再次检查版本、状态和唤醒时间。

投递租约为 5 秒。只有执行事务推进版本才会确认完成。投递进程中断或 Redis 消息丢失，租约到期后自动补投。重复任务因版本已变化失效。X04 在独立库先认领后中断，再启动两个消费者，核对全部待投递记录、动作流水和库存。降级前停止消费者并备份 execution_outbox，保留原执行版本及动作键。
