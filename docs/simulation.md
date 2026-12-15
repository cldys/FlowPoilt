# 仿真沙箱与逐单预检

## 虚拟时间

`@flowpilot/simulation-engine` 的 `newSimulation(definition, {initialState, events})` 校验并复制输入。时间戳须带时区，内部统一为毫秒。初始订单应在起点或之前，后续业务事件应在起点或之后。每轮支持 1 至 100 个事件、最多 100 名用户，触发数乘以节点数上限为 2500，避免一次同步请求长时间占用服务。

调用 `advanceSimulation(run, command)` 推进该轮，支持四种模式。

| mode | 结果 |
|---|---|
| step | 应用到下一节点所需的业务事件，只执行一个节点 |
| next | 处理下一事件或唤醒时刻的所有到期节点 |
| until | 推进至带时区的 at，包含该时刻，拒绝倒退 |
| all | 处理全部事件与挂起任务 |

同一时刻先按原始顺序写入业务事件，再按触发顺序执行到期节点。运行到查询节点才读取用户与订单。仿真服务没有数据库、队列或真实渠道连接。模拟动作、限领记录及每种券的库存保存在当前轮次。限领日使用触发事件的上海自然日。

运行 `node --test tests/simulation.test.mjs` 前先执行 `pnpm build`。W01 至 W04 覆盖到期前一秒、恰好到期、支付迟到和跨日时刻。共享引擎改动不需要数据库迁移，回退时同步回退运行时适配器。

## 隔离与恢复

每次 `POST /api/simulations` 传入本人的 workflowId、用例名 name、当前画布 definitionSnapshot、initialState、events 和可选 command。每个用例独占一轮。一次提交多笔事件可以保留上一笔的领取记录。第二次提交复用原始输入，生成独立编号。服务端固定快照，支持仿真未保存的有效画布。

- `GET /api/simulations?workflowId=…` 列出此流程最近 50 轮。按编号读取 `GET /api/simulations/{id}` 可恢复进度，历史读取没有写入。
- `POST /api/simulations/{id}/advance` 提交 version 与 command。行锁和版本检查防止双击多走一步。版本冲突时重新加载该轮。非法输入返回 400，跨账号访问返回 404。
- 先运行 `pnpm db:migrate`。simulation_runs 每行保存一个用例、独立快照和可恢复的进度。回退先停仿真入口并备份仿真表，回退应用时保留历史表。仅在可丢弃的测试库撤销迁移。无需修改演示库存或补偿 Worker。
