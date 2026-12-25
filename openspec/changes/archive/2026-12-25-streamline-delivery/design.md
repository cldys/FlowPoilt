## Decisions

- 旧验收目录和实测数据以提交 `9c9ab5d` 为准。可用 `git show 9c9ab5d:docs/portfolio-metrics.md` 查性能，同一版本的 `docs/` 下有 `acceptance.md`、`portfolio-acceptance.md`、`portfolio-models.md` 和 `model-evaluation.md`。旧样本不能替代当前验证。
- 送审摘要供人工判断。相同流程定义可能对应不同规则原文或用例，不能据此把预检通过作为自动审批条件。限领按业务活动延续，消息去重无法阻止换订单重复领取。

## Risks / Trade-offs

- 不迁移数据库。工作台知识来自已授权的知识库，精简交付内容后仍要实测检索和引用。
