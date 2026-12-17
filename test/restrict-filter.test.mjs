import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../presets/maoying/restrict.mjs'

/** 最小 cordis ctx 假件：捕获 system-prompt/assemble 处理器。 */
function makeHarness(defs = {}, config) {
  const handlers = {}
  const ctx = {
    on(event, handler) {
      ;(handlers[event] ??= []).push(handler)
      return () => {}
    },
    logger: { info() {}, warn() {} },
    effect(fn) {
      fn()
    },
    tools: {
      get(name) {
        return defs[name]
      },
    },
  }
  apply(ctx, config)
  return { handlers, ctx }
}

async function runAssemble(handlers, context, assembled) {
  const handler = handlers['system-prompt/assemble']?.[0]
  assert.ok(handler, '应注册 system-prompt/assemble 处理器')
  return handler(undefined, context, async () => assembled)
}

function agentOf(header) {
  return { session: { header } }
}

test('主编默认白名单：工具裁剪 + 被剔工具的 guidance section 一并裁掉', async () => {
  const defs = {
    create_goal: { guidance: { section: 'tool:goal' } },
    read: {},
  }
  const { handlers } = makeHarness(defs)
  const assembled = {
    tools: [
      { name: 'read' },
      { name: 'create_goal' },
      { name: 'outline' },
      { name: 'web_search' },
      { name: 'cua_run_code' },
    ],
    sections: [
      { name: 'persona', text: 'p' },
      { name: 'tool:read', text: 'r' },
      { name: 'tool:goal', text: 'g' },
      { name: 'tool:web_search', text: 'w' },
      { name: 'computer-use:dsh-cua', text: 'c' },
      { name: 'subagent:identity', text: 'i' },
    ],
  }
  const agent = agentOf({ origin: 'main' })
  agent.ctx = { tools: { get: (name) => defs[name] } }
  const result = await runAssemble(handlers, { agent }, assembled)
  assert.deepEqual(result.tools.map((t) => t.name), ['read', 'create_goal', 'outline'])
  const names = result.sections.map((s) => s.name)
  assert.deepEqual(names, ['persona', 'tool:read', 'tool:goal', 'subagent:identity'])
})

test('子代理默认豁免（主编实例不过滤子代理）', async () => {
  const { handlers } = makeHarness()
  const assembled = {
    tools: [{ name: 'read' }, { name: 'web_search' }, { name: 'cua_run_code' }],
    sections: [
      { name: 'tool:read', text: 'r' },
      { name: 'computer-use:dsh-cua', text: 'c' },
    ],
  }
  const agent = agentOf({ origin: 'subagent', delegationDepth: 1 })
  const result = await runAssemble(handlers, { agent }, assembled)
  assert.equal(result, assembled, '子代理应原样返回'
  )
})

test('角色白名单 includeChildren：子代理按角色工具面收窄并裁 CUA section', async () => {
  const { handlers } = makeHarness(
    {},
    { includeChildren: true, allow: ['read', 'glob'] },
  )
  const assembled = {
    tools: [{ name: 'read' }, { name: 'write' }, { name: 'cua_run_code' }],
    sections: [
      { name: 'persona', text: 'p' },
      { name: 'tool:read', text: 'r' },
      { name: 'tool:write', text: 'w' },
      { name: 'computer-use:dsh-cua', text: 'c' },
    ],
  }
  const agent = agentOf({ origin: 'subagent', delegationDepth: 1 })
  const result = await runAssemble(handlers, { agent }, assembled)
  assert.deepEqual(result.tools.map((t) => t.name), ['read'])
  assert.deepEqual(result.sections.map((s) => s.name), ['persona', 'tool:read'])
})

test('共享 guidance section：被剔工具与保留工具共用时保留', async () => {
  const defs = {
    read: { guidance: { section: 'tool:shared' } },
    write: { guidance: { section: 'tool:shared' } },
  }
  const { handlers } = makeHarness(defs, { allow: ['read'] })
  const assembled = {
    tools: [{ name: 'read' }, { name: 'write' }],
    sections: [{ name: 'tool:shared', text: 's' }],
  }
  const agent = agentOf({ origin: 'main' })
  agent.ctx = { tools: { get: (name) => defs[name] } }
  const result = await runAssemble(handlers, { agent }, assembled)
  assert.deepEqual(result.tools.map((t) => t.name), ['read'])
  assert.deepEqual(result.sections.map((s) => s.name), ['tool:shared'])
})

test('fail-open：无 sections 或坏输入不抛错、不丢工具外数据', async () => {
  const { handlers } = makeHarness({}, { allow: ['read'] })
  const assembled = { tools: [{ name: 'read' }, { name: 'web_search' }], marker: 'keep' }
  const result = await runAssemble(handlers, { agent: agentOf({ origin: 'main' }) }, assembled)
  assert.equal(result.marker, 'keep')
  assert.deepEqual(result.tools.map((t) => t.name), ['read'])
})
