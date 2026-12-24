import { strict as assert } from 'node:assert'
import { apply } from '../index.js'

let released = 0
let reads = 0
function mount() {
  const routes = new Map()
  const hooks = new Map()
  apply({
    sessionQuery: { async observeSession(id, options) {
      assert.equal(id, 'example')
      assert.equal(options.projectionMode, 'none')
      assert.ok(options.signal instanceof AbortSignal)
      reads++
      return { events: [], [Symbol.dispose]() { released++ } }
    } },
    agents: new Map(),
    connection: { fetch: { register(route) { routes.set(route.path, route.fetch) } } },
    on(key, hook) { hooks.set(key, hook) },
    effect(register) { register() },
  })
  const request = async () => {
    const path = '/api/session-retry/context'
    const response = await routes.get(path)(new Request('http://localhost' + path,
      { method: 'POST', body: JSON.stringify({ sessionId: 'example' }) }))
    return response.json()
  }
  return { request, close: () => hooks.get('session/disposed')({ id: 'example' }) }
}
const first = mount()
assert.equal((await first.request()).cached, false)
assert.equal((await first.request()).cached, true)
assert.equal((await mount().request()).cached, false)
first.close()
assert.equal((await first.request()).cached, false)
assert.equal(reads, 3)
assert.equal(released, reads)

// The live agent owns status. Multiple separated ranges must commit together.
const events = [
  { seq: 1, type: 'turn/start', data: { turn: 1 } },
  { seq: 2, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Q' }] } },
  { seq: 3, type: 'assistant/message', data: { turn: 1, step: 1, message: { id: 'a', content: [{ type: 'text', text: 'A' }] } } },
  { seq: 4, type: 'turn/end', data: { turn: 1 } },
  { seq: 5, type: 'system/message', data: {}, surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 } },
]
const batches = []
const agent = { status: 'running', session: {
  id: 'example', surface: { nodes: [0, 2, 5, 3] }, snapshotEvents: () => events,
  append(inputs) { batches.push(inputs); return inputs.map((_, i) => ({ seq: 7 + i })) },
} }
const hooks = new Map()
let regenerate
apply({
  sessionQuery: {}, agents: new Map([['example', agent]]),
  on(event, fn) { hooks.set(event, fn) },
  effect(fn) { fn() },
  connection: { fetch: { register(route) {
    if (route.path.endsWith('/regenerate')) regenerate = route.fetch
  } } },
})
const retry = async () => (await regenerate(new Request('http://localhost/retry', {
  method: 'POST', body: JSON.stringify({ sessionId: 'example', messageId: 'a' }),
}))).json()
assert.equal((await retry()).code, 'RUNNING')
agent.status = 'idle'
assert.equal((await retry()).deferred, true)
agent.session.surface.nodes.push(6)
const step = () => hooks.get('agent/request')({ agent, turn: 2, step: 1 }, () => 'next')
assert.equal(step(), 'next')
assert.equal(step(), 'next')
assert.equal(batches.length, 1)
assert.deepEqual(batches[0].map(input => input[2].sourceEventSeqs), [[2], [3]])
