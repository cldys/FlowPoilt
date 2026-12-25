# 正式变更

## 查重与规划

- 以项目级技能为准。宿主选中用户级同名技能时说明来源并核对项目版，不手改官方技能或删除用户版本。按需读取，同一任务复用未变化的技能和仍有效的根、存储检查结果。写入前或状态变化后重查必要动态信息，遵守工具明确要求的复查。
- 用 `openspec list --json` 核对根、存储和同目标活动变更，优先复用。用 `openspec list --specs --json` 查找并阅读相关主规格。只出正式方案时用 `.agents/skills/openspec-propose/SKILL.md`，说明推荐、影响及验收场景。常规修订按 CLI 指引更新关联工件，明确指定 `.agents/skills/openspec-update-change/SKILL.md` 时遵循交互停点。
- 优先在原能力路径增量更新。修改已有需求必须用 `MODIFIED`，保留完整需求和仍适用的场景。新增需求用 `ADDED`。已有能力尚无主规格时，在对应路径按新建主规格的增量格式首次记录本次涉及且已确认的行为，不虚构历史或扩写无关范围。独立新能力单独建规格。
- 按需用 `openspec new change`、`status` 和 `instructions` 确认 schema、依赖与路径。工件用途和格式遵循当前 schema。简单变更精简到关键取舍，复杂变更写明影响、风险和必要的迁移及回退。仅当 schema 与对应技能明确允许省略不适用的条件工件，且规划阻塞仅由该省略造成时，才可继续后续规划。其他阻塞先解决。

## 实施与恢复

- 参考 `.agents/skills/openspec-apply-change/SKILL.md`。实施或恢复前核对 `openspec instructions apply --change <名称> --json` 的状态、上下文及任务。`apply.state = blocked` 必须停止实施，补齐缺失条件并重新查询后再继续。
- 对照提案逐项核对能力与规格、规格行为与任务、已完成项与当前证据，检查影响实施或归档的 CLI 警告。即使 `specs = done` 也要确认每个所需增量都存在。有缺口先补齐，不另建进度文件。
- `tasks.md` 是唯一任务清单，按可独立验证的结果拆分，每项说明验证方法和预期现象。主 Agent 仅在实现完整且必要验证全部通过才勾选。未执行、部分验证、失败或证据失效时保持或恢复未勾选，注明缺口，补验后再继续。只跳过证据仍有效的完成项。

## 同步一次并归档

1. 全部任务完成且验证、独立审查通过后，参考 `.agents/skills/openspec-sync-specs/SKILL.md` 和 `.agents/skills/openspec-archive-change/SKILL.md`。先运行 `openspec validate <名称> --strict --no-interactive`，阅读含 INFO 在内的合并提示，逐项核对主规格和增量，不能只看退出码。
2. 对新增需求，无论使用技能还是 CLI，同名同内容视为已同步。同名不同内容停止写入，核对意图，确需修改则改为显式 `MODIFIED` 后重新核对。不得隐式覆盖。找不到修改目标时先查明原因。
3. 常规授权交付中，未同步且无冲突时用 `openspec archive <名称> --yes` 一次同步归档。部分同步只补齐缺失差异。仅无增量或逐项确认已全部同步时用 `openspec archive <名称> --yes --skip-specs`。不重复合并、不跳过校验。用户指定交互技能时遵循其停点。
4. 归档后核对主规格、归档目录和活动清单，执行 `openspec validate --all --strict --no-interactive`，另用 `openspec validate --archived` 或等效证据核实归档任务全部完成。未完成的变更保持活动，失败保留现场，查因后再继续。
5. 升级 OpenSpec 后，在隔离样例中核对新增同名需求的跳过与冲突、修改目标存在与缺失、一次同步及归档任务检查的实际行为。选项可用不能证明合并语义一致。
