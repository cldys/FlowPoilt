import test from 'node:test'
import assert from 'node:assert/strict'
import { lab } from './fixture.mjs'
import { scoreEdit } from './edit-sample.mjs'
for (const amount of [15000, 13000]) {
  test('A01 评分器 · 本地协议模拟 ' + amount + ' 分', async (t) => {
    const f = await lab(t)
    await f.gateway((_, frame) =>
      frame({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  function: {
                    name: 'propose',
                    arguments: JSON.stringify({
                      edit: { kind: 'threshold', thresholdFen: amount },
                    }),
                  },
                },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
      }),
    )
    const score = await scoreEdit(f)
    assert.equal(score.hit, amount === 15000)
  })
}
