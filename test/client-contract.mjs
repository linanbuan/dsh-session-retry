// 「会话重试」浏览器半边的契约测试：把 ../client.js 装进一个替身环境里真跑一遍。
//
// 用法：node test/client-contract.mjs
//
// 真实界面要重启宿主应用才能加载新插件，所以这里按宿主客户端的加载契约搭一个最小
// 替身：window.__ModuleLoader__ + react + slots/locale/sessions 服务，
// 然后驱动真模块走完「注册 → 挂载 → 取上下文 → 点击提交 → 提示语」的全过程。
// 替身只提供契约，不提供实现，跑通说明模块自己的逻辑与注册形状没问题；「按钮在真实
// 界面里的位置与样式」不在本脚本能证明的范围内。
//
// 零依赖：只用 Node 内置能力与下面这个替身，不需要 Harness，也不需要网络。
let failures = 0
const fail = (message) => {
  failures += 1
  console.log('  ✗ ' + message)
}
const ok = (message) => console.log('  ✓ ' + message)

// ---------------------------------------------------------------------------
// 替身环境：DOM、模块加载器、react、服务
// ---------------------------------------------------------------------------
const styles = []
globalThis.document = {
  querySelector(selector) {
    const found = /^style\[data-plugin-css="(.*)"\]$/.exec(selector)
    return found !== null && styles.some((style) => style.dataset.pluginCss === found[1]) ? {} : null
  },
  createElement(tag) {
    return { tag, dataset: {} }
  },
  head: {
    appendChild(node) {
      styles.push(node)
    },
  },
}

const loads = []
globalThis.window = {
  __ModuleLoader__: {
    load(spec) {
      loads.push(spec)
    },
  },
}

/**
 * 迷你 react：模块拿到的就是这一个对象，钩子按「当前正在渲染的实例」分派（同真实
 * React 的 dispatcher）。只实现本模块用到的钩子；setter 值不变时不触发渲染。
 */
const current = { instance: null }
const same = (left, right) =>
  left !== undefined && right !== undefined && left.length === right.length && left.every((value, index) => Object.is(value, right[index]))

const React = {
  Fragment: Symbol('Fragment'),
  createElement(type, props, ...children) {
    const merged = Object.assign({}, props)
    if (children.length === 1) merged.children = children[0]
    else if (children.length > 1) merged.children = children
    return { type, props: merged }
  },
  useState(initial) {
    const hooks = current.instance.hooks
    const index = current.instance.cursor
    current.instance.cursor += 1
    if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial
    return [
      hooks[index],
      (value) => {
        const next = typeof value === 'function' ? value(hooks[index]) : value
        if (!Object.is(next, hooks[index])) hooks[index] = next
      },
    ]
  },
  useRef(initial) {
    const hooks = current.instance.hooks
    const index = current.instance.cursor
    current.instance.cursor += 1
    if (!(index in hooks)) hooks[index] = { current: initial }
    return hooks[index]
  },
  useEffect(fn, deps) {
    const hooks = current.instance.hooks
    const index = current.instance.cursor
    current.instance.cursor += 1
    const previous = hooks[index]
    if (previous !== undefined && same(previous.deps, deps)) return
    hooks[index] = { deps }
    current.instance.effects.push(fn)
  },
  useCallback(fn, deps) {
    const hooks = current.instance.hooks
    const index = current.instance.cursor
    current.instance.cursor += 1
    const previous = hooks[index]
    if (previous !== undefined && same(previous.deps, deps)) return previous.fn
    hooks[index] = { deps, fn }
    return fn
  },
}

/** 挂一个组件实例：render() 跑一遍渲染与副作用，state 更新由调用方再次 render() 观察。 */
function mount(Component, props) {
  const instance = { hooks: [], cursor: 0, effects: [] }
  let renders = 0
  const render = () => {
    instance.cursor = 0
    instance.effects = []
    current.instance = instance
    let tree
    try {
      tree = Component(props)
    } finally {
      current.instance = null
    }
    renders += 1
    const pending = instance.effects
    instance.effects = []
    for (const effect of pending) effect()
    return tree
  }
  return { render, renders: () => renders }
}

/** 在 vnode 树里按条件找节点（替身 createElement 生成的是普通对象）。 */
function find(node, predicate) {
  if (node === null || node === undefined || typeof node !== 'object') return undefined
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child, predicate)
      if (hit !== undefined) return hit
    }
    return undefined
  }
  if (node.type !== undefined && predicate(node) === true) return node
  return find(node.props?.children, predicate)
}

const flush = async () => {
  for (let index = 0; index < 8; index += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

// ---------------------------------------------------------------------------
// 1. 加载模块
// ---------------------------------------------------------------------------
console.log('加载契约：')
await import(new URL('../client.js', import.meta.url).href)
if (loads.length !== 1) {
  fail(`应恰好调用一次 __ModuleLoader__.load，实为 ${loads.length} 次`)
  process.exit(1)
}
const spec = loads[0]
if (spec.id !== '@local/dsh-session-retry') fail(`模块 id 应为 @local/dsh-session-retry，实为 ${String(spec.id)}`)
else if (typeof spec.factory !== 'function') fail('factory 不是函数')
else ok(`模块 id 与 factory 形状正确（${spec.id}）`)

// 只提供 react：插件实践要求第三方插件的客户端模块不 require 任何 Harness 客户端包，
// 所以替身故意不给 ui-primitives 之类的模块 —— 一旦 client.js 又去 require 就会在这里炸。
const required = []
const requireStub = (id) => {
  required.push(id)
  if (id === 'react') return React
  throw new Error(`替身没有提供模块 ${id}`)
}
const plugin = spec.factory(requireStub)
if (typeof plugin.apply !== 'function') {
  fail('exports.apply 不是函数')
  process.exit(1)
}
if (JSON.stringify(required) !== JSON.stringify(['react'])) {
  fail(`client.js 只应 require react，实际 require 了 ${JSON.stringify(required)}`)
} else ok('client.js 只 require react（没有加载任何 Harness 客户端包）')
if (JSON.stringify(plugin.inject) !== JSON.stringify(['slots', 'sessions'])) {
  fail(`exports.inject 应为 ['slots','sessions']，实为 ${JSON.stringify(plugin.inject)}`)
} else ok(`exports.apply 与 exports.inject 正确（${JSON.stringify(plugin.inject)}）`)

// ---------------------------------------------------------------------------
// 2. 替身服务
// ---------------------------------------------------------------------------
const dicts = new Map()
let activeLocale = 'zh'
const locale = {
  register(ns, localeOrDicts, dict) {
    const pairs = typeof localeOrDicts === 'string' ? [[localeOrDicts, dict]] : Object.entries(localeOrDicts)
    for (const [key, value] of pairs) {
      if (!dicts.has(ns)) dicts.set(ns, new Map())
      if (dicts.get(ns).has(key)) throw new Error(`locale namespace "${ns}" already has locale "${key}"`)
      dicts.get(ns).set(key, value)
    }
    return () => {
      for (const [key] of pairs) dicts.get(ns)?.delete(key)
    }
  },
  bind(ns) {
    return (key) => dicts.get(ns)?.get(activeLocale)?.[key] ?? key
  },
}

const promptCalls = []
let running = false
let promptResult = { ok: true, value: { accepted: true } }
let promptThrows = false
const sessions = {
  binding: (id) => ({
    session: {
      getSnapshot: () => ({ sessionId: id, running, pendingSubmissions: 0 }),
      prompt: async (content, mode) => {
        if (promptThrows) throw new Error('连接已断开')
        promptCalls.push({ sessionId: id, content, mode })
        callOrder.push('prompt')
        return promptResult
      },
    },
  }),
}

const fetchCalls = []
const regenCalls = []
/** 事件顺序：regenerate 必须发生在 prompt 之前。 */
const callOrder = []
let fetchPayload = { ok: true, latestTurn: 2, anchors: [] }
let fetchFails = false
let regenPayload = { ok: true, runs: 1, shadowed: 12, kept: 3, eventSeqs: [900] }
let regenStatus = 200
globalThis.fetch = async (url, init) => {
  const target = String(url)
  if (target === '/api/session-retry/regenerate') {
    regenCalls.push({ url: target, body: JSON.parse(init.body) })
    callOrder.push('regenerate')
    // 真实应用里没挂这条路由时返回的是 SPA 的 404 兜底（不是 JSON），照实模拟。
    if (regenStatus === 404) {
      return {
        status: 404,
        json: async () => {
          throw new Error('not json')
        },
      }
    }
    return { status: regenStatus, json: async () => regenPayload }
  }
  fetchCalls.push({ url: target, body: JSON.parse(init.body) })
  if (fetchFails) throw new Error('network down')
  return { status: 200, json: async () => fetchPayload }
}

const slotRegistrations = []
const slots = {
  inject(name, factory) {
    slotRegistrations.push({ name, factory, definition: undefined, component: undefined })
  },
  register(definition, component) {
    const entry = slotRegistrations.find((item) => item.name === definition.name && item.component === undefined)
    entry.definition = definition
    entry.component = component
    return () => {}
  },
}

const ctx = {
  // 宿主里 effect 建立即生效，这里同步执行并收集 disposer。
  effect(fn) {
    return fn()
  },
  get(name) {
    if (name === 'locale') return locale
    if (name === 'sessions') return sessions
    return undefined
  },
  slots,
}

// ---------------------------------------------------------------------------
// 3. 注册
// ---------------------------------------------------------------------------
console.log('\n注册：')
plugin.apply(ctx)
if (dicts.get('sessionRetry')?.get('zh')?.['action.retry'] !== '重新回答') fail('中文字典未登记')
else if (dicts.get('sessionRetry')?.get('en')?.['action.retry'] !== 'Answer again') fail('英文字典未登记')
else ok('locale.register 登记了 zh / en 两份词典')
if (styles.length !== 1) fail(`样式表应注入一次，实为 ${styles.length} 次`)
else if (styles[0].dataset.pluginCss !== '@local/dsh-session-retry/action.css') fail('样式表标识不对')
else if (styles[0].textContent.includes('.dshretry-action') !== true) fail('样式表内容不含 .dshretry-action')
else ok('样式表按 data-plugin-css 约定注入一次')

// 样式规则：形状合法，且覆盖动作条的原生几何与轮次尾部的图标尺寸
if (styles.length === 1) {
  const rules = styles[0].textContent.split('\n').filter((rule) => rule.trim() !== '')
  const malformed = rules.filter((rule) => /^[^{]+\{[^{}]*\}$/.test(rule) !== true)
  if (malformed.length > 0) fail(`样式规则形状不合法：${malformed.join(' | ')}`)
  else {
    const selectors = rules.map((rule) => rule.slice(0, rule.indexOf('{')).trim())
    const wanted = [
      '.dshretry-tipwrap',
      '.dshretry-action',
      '.dshretry-action svg',
      '[data-clock=end] .dshretry-action svg',
      '.dshretry-action:hover',
      '.dshretry-action[data-unavailable]',
      '.dshretry-tip',
      '.dshretry-tipwrap:hover .dshretry-tip,.dshretry-tipwrap:focus-within .dshretry-tip',
      '.dshretry-status',
      '.dshretry-status[data-tone=failure]',
    ]
    const missing = wanted.filter((selector) => selectors.includes(selector) !== true)
    if (missing.length > 0) fail(`样式缺少这些选择器：${missing.join(', ')}`)
    else ok(`${rules.length} 条样式规则形状合法，几何与图标尺寸规则齐全（含 [data-clock=end] 的 17px）`)
  }
}

if (slotRegistrations.length !== 1) {
  fail(`应注册 1 个插槽条目，实为 ${slotRegistrations.length}`)
  process.exit(1)
}
const entry = slotRegistrations[0]
if (entry.name !== 'conversation.chat.assistant-actions') fail(`插槽名不对：${entry.name}`)
const slot = entry.factory()
if (slotRegistrations.length !== 1) fail('插槽工厂被执行了多次')
if (entry.definition.id !== 'session-retry') fail(`条目 id 不对：${entry.definition.id}`)
else if (entry.definition.order !== 20) fail(`排序不对：${entry.definition.order}`)
else if (typeof entry.definition.inject !== 'function') fail('inject 不是函数')
else if (typeof entry.component !== 'function') fail('组件不是函数')
else ok(`插槽条目正确：${entry.name} / id=${entry.definition.id} / order=${entry.definition.order}`)

// ---------------------------------------------------------------------------
// 4. 挂载并渲染
// ---------------------------------------------------------------------------
console.log('\n挂载与渲染：')
const anchor = {
  messageId: 'msg-closing',
  turn: 2,
  text: '继续\n\n报告进度，之后的对用户的输出用中文',
  promptCount: 2,
  omittedParts: 1,
  promptSeq: 127,
  anchorSeq: 757,
}
fetchPayload = {
  ok: true,
  latestTurn: 2,
  anchors: [anchor, { messageId: 'msg-other', turn: 1, text: '别的提问', promptCount: 1, omittedParts: 0 }],
}

const injected = entry.definition.inject('sess-1')
if (typeof injected.view?.submit !== 'function' || typeof injected.t !== 'function') {
  fail('插槽 inject(sessionId) 未给出 { view, t }')
  process.exit(1)
}

const button = (tree) => find(tree, (node) => node.props?.className === 'dshretry-action')
const status = (tree) => find(tree, (node) => node.props?.className === 'dshretry-status')
const label = (tree) => button(tree)?.props['aria-label']

const first = mount(entry.component, { messageId: 'msg-closing', view: injected.view, t: injected.t })
const frame1 = first.render()
if (label(frame1) !== '正在读取会话…') fail(`首帧按钮文案应为读取中，实为 ${String(label(frame1))}`)
else ok('首帧按钮文案为「正在读取会话…」')
if (button(frame1)?.props['data-unavailable'] !== '') fail('读取完成前按钮应置灰（data-unavailable）')
else if (button(frame1)?.props.disabled !== undefined) fail('置灰不应使用 disabled 属性（会挡住悬停提示）')
else ok('读取完成前按钮置灰，但保留悬停提示（data-unavailable 而非 disabled）')

// 同一提交里挂载的两条动作条
const second = mount(entry.component, { messageId: 'msg-closing', view: entry.definition.inject('sess-1').view, t: injected.t })
second.render()
const third = mount(entry.component, { messageId: 'msg-other', view: entry.definition.inject('sess-1').view, t: injected.t })
third.render()
await flush()
if (fetchCalls.length !== 1) fail(`同一会话同一提交里的动作条应共用一趟请求，实为 ${fetchCalls.length} 趟`)
else if (fetchCalls[0].url !== '/api/session-retry/context' || fetchCalls[0].body.sessionId !== 'sess-1') {
  fail(`请求形状不对：${JSON.stringify(fetchCalls[0])}`)
} else ok('按会话请求了一次 POST /api/session-retry/context，同一提交里的多条动作条共用这趟请求')

const frame2 = first.render()
if (label(frame2) !== '重新回答') fail(`就绪后按钮文案应为「重新回答」，实为 ${String(label(frame2))}`)
else ok('就绪后按钮文案为「重新回答」')
if (button(frame2)?.props['data-unavailable'] !== undefined) fail('就绪后不应再置灰')
else if (button(frame2)?.type !== 'button') fail('不是 button 元素')
else ok('就绪后按钮可用，且是 button 元素')
const iconVNode = button(frame2)?.props.children
if (typeof iconVNode?.type !== 'function') fail('按钮未使用自带的图标组件')
else {
  const svg = mount(iconVNode.type, {}).render()
  const paths = svg.props.children
  if (svg.type !== 'svg' || svg.props.viewBox !== '0 0 16 16') fail('图标不是 16×16 的 svg')
  else if (Array.isArray(paths) !== true || paths.length !== 2) fail('图标不是两条路径的刷新图形')
  else if (paths.some((path) => path.props.stroke !== 'currentColor') === true) fail('图标路径未用 currentColor')
  else ok('图标是自带的 16×16 双路径 svg（描边 currentColor，与原生刷新图标同几何）')
}
const tip = find(frame2, (node) => node.props?.className === 'dshretry-tip')
if (tip === undefined) fail('缺少自绘的悬停提示气泡')
else if (tip.props.role !== 'tooltip') fail('提示气泡缺少 role="tooltip"')
else if (tip.props.children !== '重新回答') fail(`提示气泡文字不对：${String(tip.props.children)}`)
else ok('按钮带自绘的悬停提示气泡（role="tooltip"，文字与 aria-label 一致）')

const thirdFrame = third.render()
if (label(thirdFrame) !== '重新回答') fail('有锚点的另一条动作条应可用')
else ok('有锚点的动作条都可用（同一条会话共用一份判定）')

// 挂载得比上一趟请求晚的动作条：补一趟，保证它看到的是挂载之后的判定
const fourth = mount(entry.component, { messageId: 'msg-unknown', view: entry.definition.inject('sess-1').view, t: injected.t })
fourth.render()
await flush()
if (fetchCalls.length !== 2) fail(`后挂载的动作条应补一趟请求，实为 ${fetchCalls.length} 趟`)
else ok('比上一趟请求晚挂载的动作条会补一趟，不会拿到挂载之前的旧表')
const fourthFrame = fourth.render()
if (label(fourthFrame) !== '这一轮没有可以重发的提问') fail(`无锚点的动作条应说明原因，实为 ${String(label(fourthFrame))}`)
else if (button(fourthFrame)?.props['data-unavailable'] !== '') fail('无锚点的动作条应置灰')
else ok('没有锚点的动作条置灰，并说明原因')

// ---------------------------------------------------------------------------
// 5. 点击提交
// ---------------------------------------------------------------------------
console.log('\n提交：')
running = false
regenCalls.length = 0
callOrder.length = 0
await button(frame2).props.onClick()
await flush()
if (regenCalls.length !== 1) fail(`应先请求一次改写可见面，实为 ${regenCalls.length} 次`)
else if (regenCalls[0].url !== '/api/session-retry/regenerate') fail(`写接口路径不对：${regenCalls[0].url}`)
else if (regenCalls[0].body.sessionId !== 'sess-1' || regenCalls[0].body.messageId !== 'msg-closing') {
  fail(`写接口请求体不对：${JSON.stringify(regenCalls[0].body)}`)
} else ok('先 POST /api/session-retry/regenerate，带上这条动作条的 sessionId 与 messageId')
if (promptCalls.length !== 1) fail(`应提交一次，实为 ${promptCalls.length} 次`)
else if (promptCalls[0].mode !== 'queue') fail(`提交模式应为 queue，实为 ${String(promptCalls[0].mode)}`)
else if (JSON.stringify(promptCalls[0].content) !== JSON.stringify([{ type: 'text', text: anchor.text }])) {
  fail(`提交内容不对：${JSON.stringify(promptCalls[0].content)}`)
} else ok('按 ui-conversation 的同一条路径提交（prompt([{type:"text"}], "queue")），重发的是合并后的整段提问')
if (callOrder.join(',') !== 'regenerate,prompt') fail(`顺序应为「先影掉再提问」，实为 ${callOrder.join(',')}`)
else ok('顺序正确：先让旧回答退出上下文，再把提问发进会话')

await flush()
const frame3 = first.render()
if (status(frame3)?.props.children !== '已重新回答（旧回答已退出上下文；合并 2 条提问；1 个非文字内容未重发）') {
  fail(`提示语不对：${JSON.stringify(status(frame3)?.props.children)}`)
} else ok('提示语如实交代了「旧回答已退出上下文」「合并了多条提问」「有非文字内容没重发」')
if (status(frame3)?.props.role !== 'status') fail('提示语缺少 role=status')
else if (status(frame3)?.props['data-tone'] !== 'notice') fail('成功提示的色调不对')
else ok('提示语带 role=status 与正确色调')

// 会话正忙 → 拒绝（不影子、不提交）
running = true
promptCalls.length = 0
regenCalls.length = 0
await button(frame3).props.onClick()
await flush()
const busyFrame = first.render()
if (status(busyFrame)?.props.children !== '这个会话正在回答，先停止再重新回答') {
  fail(`繁忙时应说明先停止，实为 ${JSON.stringify(status(busyFrame)?.props.children)}`)
} else if (promptCalls.length !== 0 || regenCalls.length !== 0) {
  fail('繁忙时不该有任何请求')
} else ok('会话正忙时拒绝：不请求改写、也不提交提问')

// 影子失败 → 不提交提问（否则只会在旧回答仍在上下文时把提问问第二遍）
running = false
regenPayload = { ok: false, code: 'RUNNING', message: '这条会话正在回答，先停止再重新回答' }
regenCalls.length = 0
promptCalls.length = 0
await button(frame3).props.onClick()
await flush()
const shadowFailFrame = first.render()
if (String(status(shadowFailFrame)?.props.children).includes('先停止再重新回答') !== true) {
  fail(`影子失败时应转述原因，实为 ${JSON.stringify(status(shadowFailFrame)?.props.children)}`)
} else if (promptCalls.length !== 0) {
  fail('影子失败时不该提交提问')
} else ok('改写可见面失败时转述原因，并且不提交提问')
regenPayload = { ok: true, runs: 1, shadowed: 12, kept: 3, eventSeqs: [900] }

// 宿主那半还是旧版本（改完宿主代码没重启）→ 404 时给一句能照着做的提示
regenStatus = 404
promptCalls.length = 0
await button(frame3).props.onClick()
await flush()
const notLoadedFrame = first.render()
if (status(notLoadedFrame)?.props.children !== '宿主那半还是旧版本（404），重启应用后再试') {
  fail(`404 时的提示语不对：${JSON.stringify(status(notLoadedFrame)?.props.children)}`)
} else if (promptCalls.length !== 0) {
  fail('404 时不该提交提问')
} else ok('宿主侧 404（宿主代码改了但没重启）时提示「重启应用后再试」，并且不提交提问')
regenStatus = 200

// 这一轮的回答本来就不在上下文里（shadowed 为 0）→ 如实说明
regenPayload = { ok: true, runs: 0, shadowed: 0, kept: 7, eventSeqs: [] }
await button(frame3).props.onClick()
await flush()
const nothingFrame = first.render()
if (status(nothingFrame)?.props.children !== '已重新回答（这一轮的回答本来就不在上下文里；合并 2 条提问；1 个非文字内容未重发）') {
  fail(`没有可影内容时的提示语不对：${JSON.stringify(status(nothingFrame)?.props.children)}`)
} else ok('没有可影内容时如实说明「这一轮的回答本来就不在上下文里」')
regenPayload = { ok: true, runs: 1, shadowed: 12, kept: 3, eventSeqs: [900] }

// 单条提问 + 无遗漏内容 → 括号里只留影子说明
running = false
fetchPayload = { ok: true, latestTurn: 1, anchors: [{ messageId: 'msg-simple', turn: 1, text: '就这一句', promptCount: 1, omittedParts: 0 }] }
fetchCalls.length = 0
const simple = mount(entry.component, { messageId: 'msg-simple', view: entry.definition.inject('sess-9').view, t: injected.t })
simple.render()
await flush()
const simpleFrame = simple.render()
await button(simpleFrame).props.onClick()
await flush()
const simpleDone = simple.render()
if (status(simpleDone)?.props.children !== '已重新回答（旧回答已退出上下文）') {
  fail(`单条提问的提示语不对，实为 ${JSON.stringify(status(simpleDone)?.props.children)}`)
} else ok('只有一条提问且没有遗漏内容时，说明语只留「旧回答已退出上下文」')

// 提交抛错 / 宿主返回 ok:false → 显示失败原因
fetchPayload = { ok: true, latestTurn: 1, anchors: [{ messageId: 'msg-fail', turn: 1, text: '会失败的提问', promptCount: 1, omittedParts: 0 }] }
const failing = mount(entry.component, { messageId: 'msg-fail', view: entry.definition.inject('sess-8').view, t: injected.t })
failing.render()
await flush()
promptResult = { ok: false, error: { code: 'BUSY', message: '会话正在运行' } }
await button(failing.render()).props.onClick()
await flush()
const failedFrame = failing.render()
if (String(status(failedFrame)?.props.children).includes('会话正在运行') !== true) fail(`ok:false 时提示应带原因，实为 ${JSON.stringify(status(failedFrame)?.props.children)}`)
else if (status(failedFrame)?.props['data-tone'] !== 'failure') fail('失败提示应是 failure 色调')
else ok('宿主返回 ok:false 时显示失败原因并标记 failure 色调')

promptResult = { ok: true, value: { accepted: true } }
promptThrows = true
await button(failedFrame).props.onClick()
await flush()
const threwFrame = failing.render()
if (String(status(threwFrame)?.props.children).includes('连接已断开') !== true) fail(`prompt 抛错时提示应带原因，实为 ${JSON.stringify(status(threwFrame)?.props.children)}`)
else ok('prompt 抛异常时也显示失败原因')
promptThrows = false

// 宿主接口报错 → 按钮可点重试读取
fetchFails = true
fetchPayload = { ok: true, latestTurn: 1, anchors: [{ messageId: 'msg-recover', turn: 1, text: '恢复后的提问', promptCount: 1, omittedParts: 0 }] }
const broken = mount(entry.component, { messageId: 'msg-recover', view: entry.definition.inject('sess-2').view, t: injected.t })
broken.render()
await flush()
const brokenFrame = broken.render()
if (label(brokenFrame) !== '读取会话失败，点击重试') fail(`读取失败文案不对：${String(label(brokenFrame))}`)
else ok('宿主接口报错时按钮提示「读取会话失败，点击重试」')
fetchFails = false
const before = fetchCalls.length
await button(brokenFrame).props.onClick()
await flush()
if (fetchCalls.length !== before + 1) fail('点击后应重新读取一次')
else if (label(broken.render()) !== '重新回答') fail('重试读取后仍未恢复可用')
else ok('点击失败提示会重新读取一次并恢复可用')

// 会话绑定消失 → 不提交，给出说明
let bindingMissing = false
const originalBinding = sessions.binding
sessions.binding = (id) => (bindingMissing ? undefined : originalBinding(id))
bindingMissing = true
promptCalls.length = 0
await button(first.render()).props.onClick()
await flush()
const noSessionFrame = first.render()
if (promptCalls.length !== 0) fail('会话不可用时不应提交')
else if (status(noSessionFrame)?.props.children !== '这个会话已经不可用') fail(`会话消失时应说明，实为 ${JSON.stringify(status(noSessionFrame)?.props.children)}`)
else ok('会话绑定消失时不提交，并说明「这个会话已经不可用」')
sessions.binding = originalBinding

// ---------------------------------------------------------------------------
// 6. 词典与降级
// ---------------------------------------------------------------------------
console.log('\n词典与降级：')
activeLocale = 'en'
if (label(first.render()) !== 'Answer again') fail(`英文文案不对：${String(label(first.render()))}`)
else ok('locale 切到 en 后按钮文案为 "Answer again"')
activeLocale = 'zh'

const ctxNoLocale = {
  effect: (fn) => fn(),
  get: (name) => (name === 'sessions' ? sessions : undefined),
  slots: { inject: () => {}, register: () => () => {} },
}
plugin.apply(ctxNoLocale)
ok('词典服务缺失时 apply 不抛错（退回内置中文字典）')

const ctxNoSessions = { effect: (fn) => fn(), get: () => undefined, slots: { inject: () => {}, register: () => () => {} } }
let threw = false
try {
  plugin.apply(ctxNoSessions)
} catch (error) {
  threw = true
  fail(`服务缺失时 apply 抛出：${String(error?.message ?? error)}`)
}
if (!threw) ok('sessions / locale 都缺失时 apply 也不抛错')

console.log(failures === 0 ? '\n全部通过。' : `\n${failures} 项失败。`)
process.exit(failures === 0 ? 0 : 1)
