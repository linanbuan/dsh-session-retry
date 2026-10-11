// retryTargets() 与 shadowPlan() 的单元测试：只用合成事件，不依赖真实会话日志。
//
//   node test/retry-targets.mjs
//
// 真实日志的端到端核对在仓库外的 verify/session-retry-test.mjs（那里会把判定结果与
// 日志里可独立读出的事实逐条对照）；影子替换在应用自己的 Session 实现上的实证在
// verify/session-retry-shadow-test.mjs。
import { retryTargets, shadowPlan } from '../index.js'

let failures = 0
const fail = (message) => {
  failures += 1
  console.log('  ✗ ' + message)
}
const ok = (message) => console.log('  ✓ ' + message)

const text = (value) => [{ type: 'text', text: value }]
const start = (seq, turn) => ({ seq, type: 'turn/start', surfaceOp: 'append', data: { turn } })
const end = (seq, turn) => ({ seq, type: 'turn/end', surfaceOp: 'append', data: { turn } })
const ask = (seq, value, extra) => ({
  seq,
  type: 'user/message',
  surfaceOp: 'append',
  data: { role: 'user', source: { kind: 'user' }, content: extra === undefined ? text(value) : [extra, ...text(value)] },
})
const answer = (seq, turn, step, id, content) => ({
  seq,
  type: 'assistant/message',
  surfaceOp: 'append',
  data: { turn, step, message: { id, role: 'assistant', content } },
})

const check = (label, actual, expected) => {
  const left = JSON.stringify(actual)
  const right = JSON.stringify(expected)
  if (left !== right) fail(`${label}\n      得到 ${left}\n      期望 ${right}`)
}

// 1. 基本形状：一轮一锚点，锚点取该轮最后一个产出文本的步骤的末条消息
{
  const result = retryTargets([
    start(1, 1),
    ask(2, '提问'),
    answer(3, 1, 1, 'a1', [{ type: 'reasoning', text: '想一下' }]),
    answer(4, 1, 2, 'a2', text('回答')),
    answer(5, 1, 2, 'a3', text('回答的续写')),
    end(6, 1),
  ])
  check('基本形状', result.anchors, [
    { messageId: 'a3', turn: 1, text: '提问', promptCount: 1, omittedParts: 0, promptSeq: 2, anchorSeq: 5 },
  ])
  if (result.latestTurn === 1) ok('一轮一会话：锚点为该轮最后一个有文本步骤的末条消息')
  else fail(`latestTurn 应为 1，实为 ${result.latestTurn}`)
}

// 2. 多轮：逐轮各给一个锚点，顺序按轮次
{
  const result = retryTargets([
    start(1, 1),
    ask(2, '第一轮提问'),
    answer(3, 1, 1, 'a1', text('第一轮回答')),
    end(4, 1),
    start(5, 2),
    ask(6, '第二轮提问'),
    answer(7, 2, 1, 'b1', text('第二轮回答')),
    end(8, 2),
  ])
  check(
    '多轮',
    result.anchors.map((anchor) => anchor.messageId),
    ['a1', 'b1'],
  )
  if (result.latestTurn === 2) ok('多轮：每轮一个锚点，latestTurn 为最大轮次')
  else fail(`latestTurn 应为 2，实为 ${result.latestTurn}`)
}

// 3. 一轮多句提问（用户在回答途中发话）：按顺序合并成一段重发
{
  const result = retryTargets([
    start(1, 1),
    ask(2, '第一句'),
    ask(3, '第二句', { type: 'image', attachment: {} }),
    answer(4, 1, 1, 'a1', text('回答')),
    end(5, 1),
  ])
  const anchor = result.anchors[0]
  check('合并文本', anchor?.text, '第一句\n\n第二句')
  check('提问数', anchor?.promptCount, 2)
  check('非文字块计数', anchor?.omittedParts, 1)
  check('首个提问 seq', anchor?.promptSeq, 2)
  if (result.anchors.length === 1) ok('一轮多句提问：合并重发且计数如实')
  else fail(`应给出 1 个锚点，实为 ${result.anchors.length}`)
}

// 4. 只有非文字内容的提问：没有可重发的文字，不给锚点
{
  const result = retryTargets([
    start(1, 1),
    { seq: 2, type: 'user/message', surfaceOp: 'append', data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'image', attachment: {} }] } },
    answer(3, 1, 1, 'a1', text('回答')),
    end(4, 1),
  ])
  check('纯图片提问', result.anchors, [])
  if (result.anchors.length === 0) ok('提问只有非文字内容时不给锚点（没有可重发的文字）')
}

// 5. 该轮没有产出文本的步骤：不给锚点（界面也不给这类轮次渲染动作条）
{
  const result = retryTargets([start(1, 1), ask(2, '提问'), answer(3, 1, 1, 'a1', [{ type: 'tool-call' }]), end(4, 1)])
  check('无文本步骤', result.anchors, [])
  if (result.anchors.length === 0 && result.latestTurn === 1) ok('该轮没有产出文本的步骤时不给锚点')
  else fail(`latestTurn 应为 1，实为 ${result.latestTurn}`)
}

// 6. 注入的消息不是提问：只有 source.kind === 'user' 才算
{
  const result = retryTargets([
    start(1, 1),
    { seq: 2, type: 'user/message', surfaceOp: 'append', data: { role: 'user', source: { kind: 'time-context' }, content: text('现在是 2026 年') } },
    ask(3, '真正的提问'),
    answer(4, 1, 1, 'a1', text('回答')),
    { seq: 5, type: 'user/message', surfaceOp: 'append', data: { role: 'user', source: { kind: 'plugin' }, content: text('插件通知') } },
    end(6, 1),
  ])
  check('注入消息', result.anchors[0]?.text, '真正的提问')
  if (result.anchors.length === 1) ok('注入的上下文与插件通知都不算提问')
  else fail(`应只认出 1 条提问，实为 ${result.anchors.length}`)
}

// 7. surfaceOp：替换事件（压缩复写旧消息）不参与判定，追加事件参与
{
  const replaced = retryTargets([
    start(1, 1),
    ask(2, '原提问'),
    { seq: 3, type: 'user/message', surfaceOp: { op: 'replace', startSeq: 2, endSeq: 2 }, data: { role: 'user', source: { kind: 'user' }, content: text('复写的旧提问') } },
    answer(4, 1, 1, 'a1', text('回答')),
    end(5, 1),
  ])
  check('替换事件被排除', replaced.anchors[0]?.text, '原提问')
  const appended = retryTargets([
    start(1, 1),
    ask(2, '原提问'),
    ask(3, '复写的旧提问'),
    answer(4, 1, 1, 'a1', text('回答')),
    end(5, 1),
  ])
  check('追加事件参与合并', appended.anchors[0]?.text, '原提问\n\n复写的旧提问')
  if (replaced.anchors[0]?.promptCount === 1 && appended.anchors[0]?.promptCount === 2) ok('surfaceOp 区分替换与追加')
}

// 8. 提问出现在锚点之后（下一轮的提问）不算本轮
{
  const result = retryTargets([
    start(1, 1),
    ask(2, '本轮提问'),
    answer(3, 1, 1, 'a1', text('本轮回答')),
    ask(4, '下一轮提问'),
    end(5, 1),
  ])
  check('越界提问', result.anchors[0]?.text, '本轮提问')
  if (result.anchors.length === 1) ok('锚点之后的提问不算本轮')
}

// 9. 边界输入：空日志与畸形事件安全降级
{
  check('空日志', retryTargets([]), { latestTurn: 0, anchors: [] })
  const junk = retryTargets([
    null,
    42,
    'x',
    {},
    { seq: 1, type: 'user/message' },
    { seq: 2, type: 'assistant/message', data: { message: {} } },
    { seq: 3, type: 'turn/start', data: {} },
    { seq: 4, type: 'assistant/message', data: { turn: 1, step: 1, message: { id: 'a1', content: text('没有轮次开始') } } },
  ])
  check('畸形事件', junk.anchors, [])
  const missing = retryTargets([start(1, 1), ask(2, '提问'), answer(3, 1, 1, 'a1', text('回答'))])
  check('缺 turn/end 也能判定', missing.anchors.map((anchor) => anchor.messageId), ['a1'])
  ok('空日志、畸形事件、缺 turn/end 都安全降级')
}

// 10. shadowPlan()：影子范围（哪些可见面节点影掉、怎么切成连续段）
{
  // 可见面：[系统0, 摘要(替换[1..5]), 提问6, 回答7, 工具8]。
  // 摘要的终点 5 早于提问 6，是「提问之前的记忆」，留；提问起及其后全影。
  const events = [
    { seq: 0, type: 'system/message', surfaceOp: 'append' },
    { seq: 3, type: 'user/message', surfaceOp: { op: 'replace', startSeq: 1, endSeq: 5 } },
    { seq: 6, type: 'user/message', surfaceOp: 'append' },
    { seq: 7, type: 'assistant/message', surfaceOp: 'append' },
    { seq: 8, type: 'tool/result', surfaceOp: 'append' },
  ]
  const plan = shadowPlan([0, 3, 6, 7, 8], events, 6)
  check('提问前的摘要保留、提问起全部影掉', plan.runs.map((run) => run.seqs), [[6, 7, 8]])
  check('影子计数', [plan.shadowed, plan.kept], [3, 2])
}

// 11. shadowPlan()：要影的节点不连续时按下标切段（摘要节点会插在可见面早期位置）
{
  // 可见面下标与 seq 不一致：[0:系统, 90:替换[80..85], 5:追加, 100:提问, 101:回答]
  const events = [
    { seq: 0, type: 'system/message', surfaceOp: 'append' },
    { seq: 90, type: 'user/message', surfaceOp: { op: 'replace', startSeq: 80, endSeq: 85 } },
    { seq: 5, type: 'user/message', surfaceOp: 'append' },
    { seq: 100, type: 'user/message', surfaceOp: 'append' },
    { seq: 101, type: 'assistant/message', surfaceOp: 'append' },
  ]
  const plan = shadowPlan([0, 90, 5, 100, 101], events, 50)
  check('不连续时切成两段', plan.runs.map((run) => [run.start, run.end, run.seqs]), [
    [1, 1, [90]],
    [3, 4, [100, 101]],
  ])
  check('段下标与段内 seq 数一致', plan.runs.map((run) => run.end - run.start + 1), [1, 2])
}

// 12. shadowPlan()：边界（终点与提问同号、提问比所有节点都大、节点缺事件、空输入）
{
  const straddle = [
    { seq: 0, type: 'system/message', surfaceOp: 'append' },
    { seq: 9, type: 'user/message', surfaceOp: { op: 'replace', startSeq: 1, endSeq: 6 } },
    { seq: 7, type: 'user/message', surfaceOp: 'append' },
  ]
  check('替换段终点正好等于提问号：影掉', shadowPlan([0, 9, 7], straddle, 6).runs.map((run) => run.seqs), [[9, 7]])
  check('提问比所有节点都新：没有可影的', shadowPlan([0, 9, 7], straddle, 100).runs, [])
  check('节点缺事件时按自身 seq 处理', shadowPlan([0, 42], [{ seq: 0, type: 'system/message', surfaceOp: 'append' }], 10).runs.map((run) => run.seqs), [[42]])
  check('空输入', shadowPlan([], [], 1), { runs: [], shadowed: 0, kept: 0 })
  check('畸形输入', shadowPlan(null, null, 1), { runs: [], shadowed: 0, kept: 0 })
  ok('影子范围：提问之前保留、提问起影掉、不连续切段、边界与畸形输入都安全')
}

console.log(failures === 0 ? '\n全部通过。' : `\n${failures} 项失败。`)
process.exit(failures === 0 ? 0 : 1)
