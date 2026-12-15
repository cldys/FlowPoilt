# 第五阶段真实模型验收

2026 年 12 月 15 日，使用合成身份、随机临时库、虚构订单和会话。原始文本只涉及测试活动，调用链没有真实营销渠道。下列结果按模型服务真实推理记录统计，不含模型列表查询、离线样例和协议替身。自动化检查及输出复核不代替产品负责人手动签收。

## DeepSeek

在相同的 deepseek-flash 模型、关闭思考、温度 0 下评测。使用[官方对话接口](https://api-docs.deepseek.com/zh-cn/)的流式响应，校验结束原因和完成帧。本节含工具调用在内共 12 次有效请求，输入 4,034，输出 256 个 Token。仅统计服务返回的用量，不推算账单金额。

### T01 结构化编排

空画布以会员满额礼的固定业务原文调用一次 copilot-v2。DeepSeek 返回完整工具调用，提案内的触发、门槛、面额、限领与分支和目标定义一致。原稿不变、审批列表及执行列表为空。输入 672、输出 60 个 Token，耗时 455 毫秒。

### A07 分类和文案

近 90 天六笔支付，另有 91 天前一笔，31 天未登录。每轮用新事件在持久化执行器运行到模拟短信后的七天等待。每轮首次分类和文案均通过，三轮各只写一条模拟短信，无权益承诺。分类提示为 classify-v1，文案为 copy-v1。

| 轮次 | 分类 | 文案字数 | 分类 / 文案耗时（毫秒） | 分类输入 / 输出 | 文案输入 / 输出 |
|---|---|---|---|---|---|
| 1 | 高频 | 32 | 255 / 765 | 135 / 5 | 108 / 24 |
| 2 | 高频 | 32 | 311 / 421 | 135 / 5 | 108 / 24 |
| 3 | 高频 | 37 | 325 / 507 | 135 / 5 | 108 / 26 |

前两轮均为「感谢您一直以来的支持，想听听您近期的体验与建议，方便时回复即可。」第三轮为「您好，感谢您一直以来的支持，想听听您近期的使用感受，如有建议欢迎随时告知。」允许重复措辞。

### X03 独立对账

北京时间 20:24:39 至 20:24:41，合成草稿发起一次 copilot-v2 请求。审计请求 ID 为 `ec54b143-3839-473d-a4c5-1dd658960036`，供应方响应 ID 为 `6a2b05cc-8055-4acb-8dd9-981829525747`。分别解析 HTTP 原始 SSE 副本、应用完成帧和数据库调用记录，标识对应，输入 1,099、输出 41 个 Token 一致。耗时 491 毫秒，首次完成，无重试。核对范围为供应方响应与应用日志，未访问账户账单。缺失用量和中断由协议模拟单独覆盖。

### 规则预审

review-v1 的正确配置、仅比较符错误、仅周期错误、两项都错分别耗时 248、471、370、321 毫秒。输入 / 输出 Token 依次为 384 / 6、384 / 16、383 / 17、383 / 27。四例结构解析及整例命中均为 4/4，字段误报和漏报均为 0。小样本不能推断通用准确率。

## 百炼混合检索和引用

A05、A06 使用北京地域 [text-embedding-v4](https://help.aliyun.com/zh/model-studio/text-embedding-synchronous-api) 和 [qwen3-rerank](https://help.aliyun.com/zh/model-studio/text-rerank-api)。K1 公开规则另加一条没有具体数字的干扰段落，K2 仅限上传管理员。两个文档生成三条 512 维向量。公开问题正确引用「仅会员单笔实付满 100 元时赠送一张 20 元券。」询问生日奖励或无权读取的内部标记时，没有引用或编造规则。三次运营重排均只收到两个公开候选，管理员查询收到三个候选并命中原文。逐次检查了发给各模型的合成请求，运营请求没有携带 K2 标记值。

| 能力 | 调用次数 | 服务返回的 Token 合计 | 耗时范围（毫秒） |
|---|---|---|---|
| 百炼文档向量化 | 2 | 66 | 130–217 |
| 百炼问题向量化 | 4 | 19 | 108–140 |
| 百炼重排 | 4 | 384 | 136–171 |
| DeepSeek 引用选择 citation-v1 | 1 | 输入 108，输出 5 | 335 |

此次真实评测共 23 次推理。DeepSeek 13 次，输入 4,142，输出 261 个 Token。百炼 10 次，向量化 85、重排 384 个 Token。用量来自响应，实际费用以各平台账单为准。不同检索方法仅在固定样本上验证可见性和原文命中，未测量大规模召回率。

## 复现

按[模型验证指南](copilot.md)准备可丢弃的 pgvector 实例，设置 FLOWPILOT_LAB_PORT，运行 `pnpm build`。使用项目本地 .env，保留两个平台的密钥在服务端。命令显式解除同名终端变量对项目配置的覆盖，仅影响该子进程。每条命令会发起真实请求，可能计费。X03 需在没有并行调用的时间窗单独运行。

```sh
env -u DEEPSEEK_API_KEY -u DASHSCOPE_API_KEY node --env-file=.env tests/copilot/evaluate-usage.mjs --deepseek
env -u DEEPSEEK_API_KEY -u DASHSCOPE_API_KEY node --env-file=.env tests/copilot/evaluate.mjs --deepseek
env -u DEEPSEEK_API_KEY -u DASHSCOPE_API_KEY node --env-file=.env tests/copilot/evaluate-review.mjs --deepseek
env -u DEEPSEEK_API_KEY -u DASHSCOPE_API_KEY node --env-file=.env tests/copilot/evaluate-proposal.mjs --deepseek
env -u DEEPSEEK_API_KEY -u DASHSCOPE_API_KEY node --env-file=.env tests/copilot/evaluate-retrieval.mjs --dashscope --deepseek
```

同日重跑本地构建与类型检查，分别为 8/8 和 13/13。离线回归全部通过，包括 13 项编辑器、调度及仿真测试，以及 32 项接口、浏览器、模型协议、迁移及队列测试。离线回归使用隔离 PostgreSQL、Redis 与 Chromium，不读取真实服务密钥。命令如下。

```sh
pnpm build
pnpm typecheck
node --test tests/editor.test.mjs tests/runtime.test.mjs tests/simulation.test.mjs
node --test --test-concurrency=1 tests/approval/*.test.mjs tests/copilot/*.test.mjs tests/copilot/queue.mjs
```

验收使用临时库，完成后停止该实例。无需迁移开发库即可复现。对话模型回退时关闭云端模式并重启 API 和 Worker，保留历史审计。
