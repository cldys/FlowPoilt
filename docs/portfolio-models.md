# 作品评测附录 · 模型与样本

证据来自 2026-12-15 [第五阶段真实模型验收记录](model-evaluation.md)。本轮只核对已保存的样本、评分逻辑、返回标识和统计，没有重新访问供应商。原始响应未作为公开附件保存，无法独立复算账单。以下分母只包括当时实际测试的合成样本。

| 单项 | 固定输入与评分办法 | 既有真实结果 |
|---|---|---|
| T01 流程生成 | [活动 A](acceptance.md#活动准备)原文和空画布，[比较完整流程定义](../tests/copilot/evaluate-proposal.mjs) | deepseek-flash，copilot-v2，解析 1/1、整例正确 1/1，455 ms，输入 672、输出 60 Token |
| A01 局部修改 | [预期副本](../tests/copilot/edit-sample.mjs)仅将门槛从 10000 分改到 15000 分。提案须可解析且完整文档一致 | **未执行**，0 个真实样本，无准确率。生成、规则预审与单字段修改分别计分 |
| T05 规则预审 | [四组比较符和限领周期](../tests/copilot/score.mjs)，字段集合比对，解析失败也算未命中 | deepseek-flash，review-v1，解析 4/4、整例 4/4，误报 0、漏报 0，248–471 ms。此处只评发现问题 |
| A05、A06 知识 | [K1、K2、干扰段及四次查询](../tests/copilot/evaluate-retrieval.mjs) | text-embedding-v4 生成 512 维向量，6 次共 85 Token。qwen3-rerank 4 次共 384 Token。公开问题引用 20 元原文，生日奖励无引用，运营候选不含私有段，管理员命中。deepseek-flash 引用选择 1 次，335 ms，输入 108、输出 5 Token |
| A07 分类和文案 | [近 90 天六笔、窗外一笔、31 天未登录](../tests/copilot/nodes.mjs)，三轮独立事件 | deepseek-flash，classify-v1 和 copy-v1，3/3 为高频，文案 32、32、37 字，未承诺优惠。逐次耗时、用量和文案见原记录 |
| X03 对账 | [独立请求](../tests/copilot/evaluate-usage.mjs)仅解释触发条件，比较 SSE、完成帧和调用日志 | 20:24:39 至 20:24:41，审计 ID `ec54b143-3839-473d-a4c5-1dd658960036`，响应 ID `6a2b05cc-8055-4acb-8dd9-981829525747`，1 次、491 ms、输入 1099、输出 41 Token，无重试 |

合计 23 次。DeepSeek 13 次，输入 4142、输出 261 Token。百炼向量化和重排合计 10 次。小样本无法推断复杂营销需求的总体正确率或大规模知识库召回率。

## 未执行项及预算

A01 的拒绝、应用、撤销和局部修改保护已通过[本地集成测试](../tests/copilot/proposals.test.mjs)。[评分器自检](../tests/copilot/edit-sample.test.mjs)用本地协议替身分别返回 15000 和 13000 分，验证正确与错误两条路径。两条均不计入真实样本。

另行批准 **最多 1 次 DeepSeek 对话调用** 后，可在已配置的独立临时测试环境用 [evaluate-edit.mjs](../tests/copilot/evaluate-edit.mjs) 的 `--deepseek --one-request` 模式采样。只传合成活动和“只把金额门槛调到 150 元”，不应用提案。保留模型、响应标识、耗时、用量和命中结果。即使未命中也记录该次结果，不自动补采。该入口不在 CI 范围内。
