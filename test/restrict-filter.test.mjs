import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, MAIN_AGENT_ALLOW } from '../presets/maoying/restrict.mjs'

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

test('宿主 ≥0.2.2 真实形状（assembled 无 tools）：仍按 allow 裁宿主直注 section，且不伪造 tools', async () => {
  const defs = {
    read: {},
    create_goal: {},
    get_goal: {},
    update_goal: {},
    job_output: {},
    job_list: {},
    job_kill: {},
    send_message: {},
    list_agents: {},
    interrupt_agent: {},
    bash: {},
  }
  // 主编默认白名单（无 config）
  const { handlers } = makeHarness(defs)
  const sections = [
    { name: 'persona', text: 'p' },
    { name: 'plan:policy', text: 'plan' },
    { name: 'tool:read', text: 'r' },
    { name: 'tool:goal', text: 'g' },
    { name: 'tool:jobs', text: 'j' },
    { name: 'tool:bash', text: 'b' },
    { name: 'tool:subagent', text: 's' },
    { name: 'tool:web_search', text: 'w' }, // 主编白名单外
    { name: 'tool:web_fetch', text: 'f' }, // 主编白名单外（fetch 委派 research）
    { name: 'tool:pwsh', text: 'p' }, // 白名单含 pwsh（Windows 工具名）
    { name: 'computer-use:dsh-cua', text: 'c' }, // CUA 未在白名单
  ]
  const agent = agentOf({ origin: 'main' })
  agent.ctx = { tools: { get: (name) => defs[name] } }
  const result = await runAssemble(handlers, { agent }, { sections, contexts: [], variables: {} })
  assert.equal('tools' in result, false, '宿主自己管 tools，不得写回 [] 覆盖')
  assert.deepEqual(
    result.sections.map((s) => s.name),
    ['persona', 'plan:policy', 'tool:read', 'tool:goal', 'tool:jobs', 'tool:bash', 'tool:subagent', 'tool:pwsh'],
  )
})

test('角色白名单（无 tools 的真实形状）：web 工具 section 保留，goal/CUA section 裁掉', async () => {
  const defs = {
    read: {},
    write: {},
    edit: {},
    glob: {},
    grep: {},
    web_search: {},
    web_fetch: {},
    ask_user_question: {},
    todo_write: {},
  }
  const { handlers } = makeHarness(defs, {
    allow: ['read', 'read_image', 'write', 'edit', 'glob', 'grep', 'web_search', 'web_fetch', 'ask_user_question', 'todo_write'],
  })
  const sections = [
    { name: 'tool:read', text: 'r' },
    { name: 'tool:web_search', text: 'w' },
    { name: 'tool:web_fetch', text: 'f' },
    { name: 'tool:goal', text: 'g' },
    { name: 'computer-use:dsh-cua', text: 'c' },
    { name: 'tool:subagent', text: 's' },
  ]
  const agent = agentOf({ origin: 'main' })
  agent.ctx = { tools: { get: (name) => defs[name] } }
  const result = await runAssemble(handlers, { agent }, { sections })
  assert.deepEqual(result.sections.map((s) => s.name), ['tool:read', 'tool:web_search', 'tool:web_fetch'])
})

test('MAIN_AGENT_ALLOW 导出口径：含 bash + pwsh，排除 skill 与 web_search', () => {
  assert.ok(MAIN_AGENT_ALLOW.includes('bash'))
  assert.ok(MAIN_AGENT_ALLOW.includes('pwsh'))
  assert.ok(!MAIN_AGENT_ALLOW.includes('skill'))
  assert.ok(!MAIN_AGENT_ALLOW.includes('web_search'))
  assert.ok(Array.isArray(MAIN_AGENT_ALLOW))
  assert.ok(Object.isFrozen(MAIN_AGENT_ALLOW))
})

test('真实形状 fail-open：无 tools 列表且 registry 全查不到时，只裁已知别名 section，不猜裁 tool:<name>', async () => {
  const { handlers } = makeHarness({}, { allow: ['read'] })
  const assembled = {
    sections: [
      { name: 'tool:read', text: 'r' },
      { name: 'tool:goal', text: 'g' },
      { name: 'tool:custom', text: 'c' },
      { name: 'persona', text: 'p' },
    ],
  }
  const result = await runAssemble(handlers, { agent: agentOf({ origin: 'main' }) }, assembled)
  assert.deepEqual(result.sections.map((s) => s.name), ['tool:read', 'tool:custom', 'persona'])
  assert.equal('tools' in result, false)
})
