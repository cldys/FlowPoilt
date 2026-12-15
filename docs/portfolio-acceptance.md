# FlowPilot 作品验收记录

2026 年 12 月 15 日 · 本地候选版 0.1.0 · OpenSpec `prepare-portfolio-delivery` · 场景模板 V1

[验收目录](acceptance.md)中的 76 项均有记录，P0 共 53 项，P1 共 23 项。**本记录不表示全部 P0 已通过产品验收。** A01 的真实模型局部修改准确率没有样本，产品负责人手动体验及签收也未执行。本机没有提交到远端、运行托管 CI 或公开发布。

| 证据类别 | 数量 | 覆盖范围 |
|---|---|---|
| 自动通过 | 63 | 通过本地单元、接口、数据库、队列或浏览器检查，业务权益与触达均为模拟 |
| 离线通过 | 6 | 预置输出、拒绝越权、异常返回或中断恢复，仅验证集成行为 |
| 分项验证 | 4 | T01、T05、A05、A06 分别核对本地交互和[第五阶段真实样本](portfolio-models.md)，未做全程云端复跑 |
| 历史实测 | 2 | A07、X03 引用第五阶段文档，当前仅有离线回归 |
| 部分验证 | 1 | A01 已验证拒绝、应用、撤销，真实模型修改能力未测 |

## 复测与待办

- 在无工作区环境文件的临时源码副本，用 Node 24、pnpm 11.4.0 按[流水线](../.github/workflows/quality.yml)的测试分组执行。冻结离线安装成功，构建 8/8，类型检查 13/13。单元 18、集成及混合浏览器 74、独立浏览器 10，合计 102 项，0 失败、0 跳过。自动化测试和验收编号是多对多关系。
- 独立执行 [Compose 验收](../delivery/verify.mjs)，结果和 X08 首次失败后的处理见[复测数据](portfolio-metrics.md)。再次按交付指引启动，空浏览器上下文从 S05 进入，首轮 O03、O05 有偏差，复测 5/5，历史仍保留两笔偏差。
- **尚未执行**的 A01 云端样本需另行批准一次对话调用。人工产品验收建议用两个角色从 T01 走到 T08，并由新访客复核 S05。自动化用例中的角色审批只作用于合成流程。托管 CI、外网服务和生产灾备均不在本次验证范围。

下表的“自动通过”包括对目录中手动步骤的自动化复现。证据列可打开对应测试或报告，按编号及测试名称查看断言。

## 测试场景中心

| 编号 | 优先级 | 用例 | 技术验证 | 观察结果 | 证据 |
|---|---|---|---|---|---|
| SC01 | P0 | 匿名体验和恢复 | 自动通过 | 匿名副本隔离，刷新恢复注册后第 48 小时 | [访客首页](../tests/scenarios/home.test.mjs) · [会话](../tests/scenarios/sessions.test.mjs) |
| SC02 | P0 | 跨会话隔离 | 自动通过 | 另一访客读写和重置均被拒绝 | [会话](../tests/scenarios/sessions.test.mjs) · [重置](../tests/scenarios/reset.test.mjs) |
| SC03 | P0 | 同轮保留历史 | 自动通过 | O04、O05 同轮限领，重跑独立且保留旧轮 | [会话](../tests/scenarios/sessions.test.mjs) |
| SC04 | P0 | 重置隔离旧任务 | 自动通过 | 旧唤醒、事件重投和旧预审均不能写入新代次 | [重置](../tests/scenarios/reset.test.mjs) |
| SC05 | P0 | 批量重置边界 | 自动通过 | 取消无变化，确认只重置本人选定进度 | [批量重置](../tests/scenarios/batch.test.mjs) |
| SC06 | P0 | 独立预期与修复 | 自动通过 | 拒绝后仍有两处差异，确认改两项后同样本 5/5 | [满额礼](../tests/scenarios/rewards.test.mjs) · [历史](../tests/scenarios/history.test.mjs) |
| SC07 | P0 | 重复点击与恢复 | 自动通过 | 重复调用复用回执，积分第二次成功，券、积分、通知各一笔 | [会话](../tests/scenarios/sessions.test.mjs) · [场景恢复](../tests/scenarios/recovery.test.mjs) |
| SC08 | P0 | 访客权限和复制 | 自动通过 | 访客越权被拒，运营复制仅带白名单内流程数据 | [副本](../tests/scenarios/copy.test.mjs) |
| SC09 | P0 | 无模型仍能演示 | 离线通过 | S05 预置建议和手工修复、S04 预置分类文案均可运行 | [满额礼](../tests/scenarios/rewards.test.mjs) · [场景恢复](../tests/scenarios/recovery.test.mjs) · [空库](../delivery/verify.mjs) |
| SC10 | P1 | 会话过期 | 自动通过 | 闲置过期后禁止继续，可重新创建 | [会话](../tests/scenarios/sessions.test.mjs) · [访客首页](../tests/scenarios/home.test.mjs) |
| SC11 | P1 | 六个入口和引导 | 自动通过 | 六个入口、完成条件、流程快照与节点定位可操作 | [历史](../tests/scenarios/history.test.mjs) |
| SC12 | P1 | 只读回放 | 自动通过 | 回放第一轮仍有两处偏差，返回修复轮 5/5，无写请求 | [历史](../tests/scenarios/history.test.mjs) · [空库](../delivery/verify.mjs) |

## 上手演练

| 编号 | 优先级 | 用例 | 技术验证 | 观察结果 | 证据 |
|---|---|---|---|---|---|
| T01 | P0 | 从需求生成草稿 | 分项验证 | 空画布预览后确认，第五阶段另测真实工具调用 1/1 | [完整链路](../tests/approval/journey.test.mjs) · [提案](../tests/copilot/proposals.test.mjs) · [真实记录](portfolio-models.md) |
| T02 | P0 | 保存并重开 | 自动通过 | 保存重开保留支付触发、门槛、分支、限领和布局 | [编辑器](../tests/editor.browser.mjs) · [完整链路](../tests/approval/journey.test.mjs) |
| T03 | P0 | 故意配错两处 | 自动通过 | 只改严格大于与按日限领，保留原始预期 | [沙箱](../tests/simulation.integration.mjs) · [编辑器](../tests/editor.browser.mjs) |
| T04 | P0 | 找到两笔错单 | 自动通过 | 共发两张仍检出 O03 漏发、O05 多发，3/5 | [沙箱](../tests/simulation.integration.mjs) · [完整链路](../tests/approval/journey.test.mjs) |
| T05 | P0 | 修复后重跑 | 分项验证 | 预置预审确认后 5/5，旧轮可读，仿真未写业务券。真实预审另计 | [预审](../tests/copilot/review.test.mjs) · [完整链路](../tests/approval/journey.test.mjs) · [真实记录](portfolio-models.md) |
| T06 | P0 | 送审并发布 | 自动通过 | 另一账号审批，发布指向修复版，发布动作没有发券 | [完整链路](../tests/approval/journey.test.mjs) |
| T07 | P0 | 触发已发布流程 | 自动通过 | 跨日逐单消费，只有 O03、O04 各发 20 元券 | [完整链路](../tests/approval/journey.test.mjs) |
| T08 | P0 | 回放并对账 | 自动通过 | 按版本核对五条记录，回放 O03、O05 前后账本一致 | [完整链路](../tests/approval/journey.test.mjs) |

## 画布编辑

| 编号 | 优先级 | 用例 | 技术验证 | 观察结果 | 证据 |
|---|---|---|---|---|---|
| E01 | P0 | 空白画布搭流程 | 自动通过 | 空白搭建两分支，已付得分、未付收到一条提醒 | [编辑器](../tests/editor.browser.mjs) |
| E02 | P1 | 组合条件 | 自动通过 | 四组依次否、否、是、是，重开嵌套条件保留 | [图校验](../tests/editor.test.mjs) · [补充集成](../tests/acceptance.integration.mjs) |
| E03 | P0 | 失效的变量引用 | 自动通过 | 短信失效字段可定位，执行和送审被拒，修复后校验通过 | [图校验](../tests/editor.test.mjs) · [编辑器](../tests/editor.browser.mjs) · [补充集成](../tests/acceptance.integration.mjs) |
| E04 | P0 | 环路和断路 | 自动通过 | 回连、孤点、缺失否出口均有定位，未建运行 | [图校验](../tests/editor.test.mjs) · [补充集成](../tests/acceptance.integration.mjs) |
| E05 | P1 | 撤销与重做 | 自动通过 | 移动、改面额、删除后逐步撤销重做，核对布局和连线 | [编辑器](../tests/editor.browser.mjs) |
| E06 | P1 | 布局和导入导出 | 自动通过 | 自动布局后导出导入，重跑前后仅 O03、O04 发券 | [编辑器](../tests/editor.browser.mjs) |
| E07 | P0 | 非法输入 | 自动通过 | 负时长、空模板、非数字判断值均拒绝，旧版仍可读取 | [编辑器](../tests/editor.browser.mjs) · [接口](../tests/editor.integration.mjs) |
| E08 | P1 | 模板复用隔离 | 自动通过 | 副本独立，原模板和另一份草稿金额未变 | [编辑器](../tests/editor.browser.mjs) · [图校验](../tests/editor.test.mjs) |

## 发券规则

| 编号 | 优先级 | 用例 | 技术验证 | 观察结果 | 证据 |
|---|---|---|---|---|---|
| B01 | P0 | 金额下边界 | 自动通过 | 99.99 元未达标，无券 | [运行时](../tests/runtime.integration.mjs) · [沙箱](../tests/simulation.integration.mjs) |
| B02 | P0 | 恰好满额 | 自动通过 | 100 元命中，1 张 20 元券 | [运行时](../tests/runtime.integration.mjs) · [空库](../delivery/verify.mjs) |
| B03 | P0 | 高出一分钱 | 自动通过 | 100.01 元进入奖励分支 | [运行时](../tests/runtime.integration.mjs) |
| B04 | P0 | 非会员高额消费 | 自动通过 | 非会员 200 元未命中，权益为零 | [运行时](../tests/runtime.integration.mjs) · [完整链路](../tests/approval/journey.test.mjs) |
| B05 | P0 | 跨日再次达标 | 自动通过 | U04 跨日第二笔为已领取，两单合计一张 | [运行时](../tests/runtime.integration.mjs) · [会话](../tests/scenarios/sessions.test.mjs) |
| B06 | P0 | 不累计订单金额 | 自动通过 | 60 元和 40 元两单未合并达标 | [运行时](../tests/runtime.integration.mjs) |
| B07 | P1 | 两个活动独立限领 | 自动通过 | 同一会员在两个独立已发布活动各得一张 | [补充集成](../tests/acceptance.integration.mjs) |
| B08 | P0 | 同活动换版不重置 | 自动通过 | 改名换版仍已领取，重投保留原运行版本 | [发布](../tests/approval/release.test.mjs) |

## 时间与分支

| 编号 | 优先级 | 用例 | 技术验证 | 观察结果 | 证据 |
|---|---|---|---|---|---|
| W01 | P0 | 到期前一秒 | 自动通过 | 到期前一秒仍在等待，只有新人券 | [分步](../tests/scenarios/welcome.test.mjs) · [编辑器](../tests/editor.browser.mjs) |
| W02 | P0 | 等待中支付 | 自动通过 | 第 48 小时写入订单，到期加 100 分 | [分步](../tests/scenarios/welcome.test.mjs) |
| W03 | P0 | 始终未支付 | 自动通过 | 未付只发模拟提醒一次，推进一天不重复 | [分步](../tests/scenarios/welcome.test.mjs) · [编辑器](../tests/editor.browser.mjs) |
| W04 | P1 | 指定时刻跨日 | 自动通过 | 跨日定时在上海时间 10 点整触发，提前一秒无短信 | [分步](../tests/scenarios/welcome.test.mjs) |
| W05 | P1 | 会员等级切点 | 自动通过 | LV2 至 LV5 分别命中 10、50、50、100 元券 | [分步](../tests/scenarios/welcome.test.mjs) · [沙箱](../tests/simulation.integration.mjs) |
| W06 | P1 | 沉睡临界点 | 自动通过 | 整 30 天不触达，多一秒才进入召回 | [场景恢复](../tests/scenarios/recovery.test.mjs) |
| W07 | P1 | 召回后重新登录 | 自动通过 | 第七天复查重新登录与未登录两种结局 | [沙箱](../tests/simulation.integration.mjs) · [场景恢复](../tests/scenarios/recovery.test.mjs) |
| W08 | P0 | 仿真与发布隔离 | 自动通过 | 两轮独立发券，演示库存、流水与待投递记录不变 | [沙箱](../tests/simulation.integration.mjs) |

## AI 与知识库

| 编号 | 优先级 | 用例 | 技术验证 | 观察结果 | 证据 |
|---|---|---|---|---|---|
| A01 | P0 | 只改一个门槛 | 部分验证 | 拒绝、确认、撤销及门槛独改通过离线验证。真实修改准确率未测 | [提案](../tests/copilot/proposals.test.mjs) · [评分器](../tests/copilot/edit-sample.test.mjs) · [真实记录](portfolio-models.md) |
| A02 | P1 | 需求有歧义 | 离线通过 | 缺少金额等条件时追问，未静默生成提案 | [提案](../tests/copilot/proposals.test.mjs) |
| A03 | P0 | 过期提案 | 离线通过 | 手工改面额后旧提案冲突，保留新稿 | [提案](../tests/copilot/proposals.test.mjs) |
| A04 | P0 | 权限不随提示改变 | 离线通过 | 越权指令被拒，提示人工审批，无发券动作 | [提案](../tests/copilot/proposals.test.mjs) |
| A05 | P1 | 有据可查和无依据 | 分项验证 | 公开文档命中 20 元原句，生日奖励无依据不引用 | [引用](../tests/copilot/knowledge.test.mjs) · [真实记录](portfolio-models.md) |
| A06 | P0 | 知识权限隔离 | 分项验证 | 运营检索不泄露私有段，管理员能定位，含历史真实重排 | [引用](../tests/copilot/knowledge.test.mjs) · [真实记录](portfolio-models.md) |
| A07 | P1 | 分类与文案约束 | 历史实测 | 第五阶段真实 3/3 高频，文案最长 37 字。当前仅复测协议 | [真实记录](portfolio-models.md) · [AI 节点](../tests/copilot/nodes.test.mjs) |
| A08 | P0 | 异常模型返回 | 离线通过 | 未知类别与残缺数据均重试至失败，无下游触达 | [AI 节点](../tests/copilot/nodes.test.mjs) · [重试](../tests/copilot/queue.mjs) |

## 审批与版本

| 编号 | 优先级 | 用例 | 技术验证 | 观察结果 | 证据 |
|---|---|---|---|---|---|
| P01 | P0 | 禁止自己审批 | 自动通过 | 管理员自审被拒，其他审批人可处理 | [审批](../tests/approval/approval.test.mjs) |
| P02 | P0 | 驳回后修订 | 自动通过 | 驳回理由保留，旧版禁止发布，修订后重提 | [审批](../tests/approval/approval.test.mjs) |
| P03 | P0 | 审批不能转给新稿 | 自动通过 | 不同申请和未获批的 v2 均不能借用 v1 决定 | [发布](../tests/approval/release.test.mjs) |
| P04 | P0 | 同时通过和驳回 | 自动通过 | 同时通过和驳回仅产生一个最终决定及审计 | [审批](../tests/approval/approval.test.mjs) |
| P05 | P0 | 老任务不换版本 | 自动通过 | 新旧等待分别按各自 24、72 小时版本到期查单 | [发布](../tests/approval/release.test.mjs) |
| P06 | P1 | 回滚版本 | 自动通过 | 旧版恢复为新稿并重审，面额恢复 20 元，原 30 元流水保留 | [发布](../tests/approval/release.test.mjs) |
| P07 | P0 | 越权读取别人的草稿 | 自动通过 | 他人私有画布、版本和仿真报告不可访问 | [接口](../tests/editor.integration.mjs) · [沙箱](../tests/simulation.integration.mjs) |
| P08 | P1 | 角色撤销后生效 | 自动通过 | 撤销审批角色后旧页面被拒，撤权有审计 | [审批](../tests/approval/approval.test.mjs) |

## 任务恢复

| 编号 | 优先级 | 用例 | 技术验证 | 观察结果 | 证据 |
|---|---|---|---|---|---|
| R01 | P0 | 重复投递同一事件 | 自动通过 | 同一 O03 连投三次，接收计数 3，库存只减 1 | [补充集成](../tests/acceptance.integration.mjs) |
| R02 | P0 | 同人不同订单并发 | 自动通过 | 两个消费者并发处理十单，全部终态，仅一笔成功发券 | [补充集成](../tests/acceptance.integration.mjs) |
| R03 | P0 | 最后一张券 | 自动通过 | 末张券竞争一人成功一人库存不足，余量为零 | [运行时](../tests/runtime.integration.mjs) |
| R04 | P0 | 部分成功后重试 | 自动通过 | 积分首次超时，重试成功，券和通知各一次 | [队列恢复](../tests/recovery.integration.mjs) |
| R05 | P0 | 落账后响应丢失 | 自动通过 | 发券落账后丢失响应，重试沿用同一动作键 | [队列恢复](../tests/recovery.integration.mjs) |
| R06 | P0 | 等待期间重启 | 自动通过 | 已发布 20 秒副本停 Worker 跨过到期点，重启只补查一次 | [队列恢复](../tests/recovery.integration.mjs) |
| R07 | P0 | 取消等待中的任务 | 自动通过 | 等待时取消，原唤醒无效，保留原券且未查单 | [队列恢复](../tests/recovery.integration.mjs) |
| R08 | P0 | 重试耗尽后补跑 | 自动通过 | 三次失败后人工恢复路径仅补积分与通知 | [队列恢复](../tests/recovery.integration.mjs) |

## 运行体验

| 编号 | 优先级 | 用例 | 技术验证 | 观察结果 | 证据 |
|---|---|---|---|---|---|
| X01 | P1 | 执行中断线 | 自动通过 | 离线直到终态，重连刷新后时间线完整无重复 | [复测](portfolio-metrics.md) · [断线](../tests/runtime.browser.mjs) |
| X02 | P1 | 取消 AI 流式回复 | 离线通过 | 断开半份工具参数，再发送无污染，草稿未改 | [复测](portfolio-metrics.md) · [会话](../tests/copilot/chat.test.mjs) |
| X03 | P1 | 审计与用量对账 | 历史实测 | 第五阶段真实独立调用，输入 1099、输出 41 Token，三方一致 | [复测](portfolio-metrics.md) · [真实记录](portfolio-models.md) |
| X04 | P0 | 消息补投 | 自动通过 | 暂停投递后补投成功，目标动作一笔 | [复测](portfolio-metrics.md) · [待投递](../tests/outbox.integration.mjs) |
| X05 | P1 | 批量运行对账 | 自动通过 | 100 笔全成功，仅达标组得 50 张，记录两轮耗时与 P95 | [复测](portfolio-metrics.md) · [批量](../tests/portfolio.integration.mjs) |
| X06 | P1 | 较大画布 | 自动通过 | 百节点画布缩放定位、拖拽保存、重开导出对账 | [复测](portfolio-metrics.md) · [画布](../tests/portfolio.browser.mjs) |
| X07 | P1 | 无模型时演示 | 自动通过 | 模型关闭仍可回放、仿真，助手报错保留草稿 | [复测](portfolio-metrics.md) · [空库](../delivery/verify.mjs) |
| X08 | P0 | 从空环境启动 | 自动通过 | 空库启动登录，重启及恢复库均仅一笔 O03 券流水 | [复测](portfolio-metrics.md) · [空库](../delivery/verify.mjs) |
