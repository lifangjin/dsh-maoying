/**
 * 毛颖工具面白名单（restrict.mjs）
 *
 * dsh-maoying 毛颖创作 preset 组件。挂 system-prompt/assemble
 * 瀑布，把 agent 的模型可见工具面收窄到白名单，并把对应工具的 prompt
 * guidance section 一并裁掉（0.3.0 起宿主默认挂载的 Computer Use 在非 ptc
 * preset 的每个 Agent 上都注册 `cua_run_code` 工具与 `computer-use:dsh-cua`
 * guidance section；只过滤 tools、不过滤 section 会留下「有指引、无工具」）。
 *
 * 两种用法：
 *   - 主编 preset：不传 config（白名单 = MAIN_AGENT_ALLOW）。委派子代理不在此过滤
 *     ——子代理用角色 preset，有自己的白名单实例。
 *   - 角色 preset（5 张帮手）：config 传 allow + includeChildren: true。子代理
 *     （origin: 'subagent'）与直接选中该 preset 的会话主 agent 都按该角色的工具
 *     行白名单收窄，宿主根级注入的工具（cua_run_code、mcp__*、插件工具）一并剔出。
 *
 * 主编保留：
 *   - 角色委派：outline / draft / review / lore / research
 *   - 子代理管理：send_message / list_agents / interrupt_agent
 *   - 内部检索（热路径，不绕委派）：glob / grep / read / read_image / bash
 *   - 协调：todo_write / ask_user_question / goal_* / job_* / exit_plan_mode
 *
 * 主编看不到（白名单外收窄——只为省请求成本，不是安全边界）：web_search /
 * web_fetch（考据委派 research）、skill 目录（registry deny 堵 ~1.3k 注入）、
 * 以及未列出的一切通用委派与工作流工具。
 *
 * write / edit 保留在白名单（见 MAIN_AGENT_ALLOW）：主编需要亲自做小修
 * 小补（改 phase、补 frontmatter、微调摘要），这些活不值得委派一次。写手
 * 委派以 toolName: draft 注册（#2：委派行会注册 prompt section
 * `tool:${toolName}`，与 tool-fs 的 tool:write 同 scope 撞名会让整个 preset
 * 挂载失败），'write' 在白名单里只指文件写工具，一名双义已解除。
 *
 * Host 工具（mcp__*、插件工具）一律不硬编码——是否挂载是检测期事实，
 * 硬编码会让未装对应插件的宿主直接出错。本文件只留 dsh 核心工具。
 *
 * Fail-open：任何意外错误原样返回 assembly，过滤器 bug 绝不能弄死会话。
 */

/** Cordis plugin name used by loader diagnostics. */
export const name = 'maoying-restrict'

/** Prompt assembly and the tool registry must exist before this filter runs. */
export const inject = ['systemPrompt', 'tools']

/** 主编（主 agent）白名单。对 assembly.tools（注册后）的名字做匹配，未挂载的工具自然缺席，不报错。 */
const MAIN_AGENT_ALLOW = new Set([
  // ── 角色委派 ─────────────────────────────────────────────────────
  'outline',
  // 命名注意（#2）：写手委派以 toolName: draft 注册——委派组件为每个委派行
  // 注册 prompt section `tool:${toolName}`，与 tool-fs 的字面名 tool:write
  // 在同一 scope 撞名会让整个 preset 挂载失败。委派名须避开 tool-fs /
  // tool-fs-search 的工具名集合 {read, write, edit, glob, grep}。
  'draft',
  'review',
  'lore',
  'research',
  // ── 子代理管理 ───────────────────────────────────────────────────
  'send_message',
  'list_agents',
  'interrupt_agent',
  // ── 内部检索（热路径） ───────────────────────────────────────────
  'glob',
  'grep',
  'read',
  'read_image',
  'bash',
  // ── 协调 ─────────────────────────────────────────────────────────
  'todo_write',
  'ask_user_question',
  'get_goal',
  'create_goal',
  'update_goal',
  'exit_plan_mode',
  'job_output',
  'job_list',
  'job_kill',
  // ── 主编亲笔（小修小补不过委派） ────────────────────────────────
  // 'write' 是 tool-fs 的文件写工具（写手委派已改名 draft 注册，'write'
  // 一名双义解除，此区按文件写本义放行）。
  'write',
  'edit',
])

/**
 * registry 级补充：skill 目录注入（dsh-tool-skill）的守卫看的是 registry 可见性
 * 而非上面的模型可见面，因此对 agent 在 agent/created 时做 registry deny，
 * 把 ~1.3k-token 的技能目录注入一并堵住。角色白名单里 allow 了 skill 的 preset
 * 不会命中（deny 只挑 !allow 的项）。
 */
const MAIN_AGENT_REGISTRY_DENY = ['skill']

/**
 * 不走 ctx.tools.register guidance、由宿主插件直接注册的 prompt section 名
 * 到所属工具名的映射。0.3.0-rc.2 起 Computer Use 默认挂载：非 ptc preset 的
 * 每个 Agent 会拿到 `cua_run_code` 工具 + `computer-use:dsh-cua` 指引 section
 * （raw 模式的 ptc preset 是 `cua`）。工具被白名单剔除后该 section 不会自动消失，
 * 故按 section 名裁掉。
 */
const SECTION_TOOL_ALIASES = {
  'computer-use:dsh-cua': ['cua', 'cua_run_code'],
}

/**
 * context.agent 是否为委派子代理而非会话主 agent。子会话头部带
 * origin: 'subagent' 与 delegationDepth >= 1；origin 是持久信号，delegationDepth
 * 作 belt-and-braces 兜底。
 */
function isDelegatedChild(agent) {
  const header = agent?.session?.header
  if (header === undefined) return false
  // 括号必须显式：?? 的优先级低于比较运算符，裸写 delegationDepth ?? 0 > 0
  // 会被解析成 delegationDepth ?? (0 > 0)——当前取值侥幸同义，显式括号防未来
  // 改默认值/比较符时悄悄变义。
  return header.origin === 'subagent' || (header.delegationDepth ?? 0) > 0
}

/** 工具定义的 guidance section 名；缺省与 dsh-tools 一致用 `tool:<name>`。 */
function guidanceSectionName(def, toolName) {
  const section = def?.guidance?.section
  return typeof section === 'string' && section !== '' ? section : `tool:${toolName}`
}

/**
 * 裁掉被白名单剔除工具的 prompt section。共享 section（glean 自各工具定义
 * guidance.section，如 tool:goal 由 create_goal/get_goal/update_goal 共用）只要
 * 还有任一保留工具引用就保留；被剔除工具独占的 section 才裁。
 * 非工具 section（persona / agent-instructions / subagent:identity / plan:* 等）
 * 原样透传。
 */
function filterToolSections(sections, droppedToolNames, keptToolNames, lookupToolDef) {
  if (!Array.isArray(sections)) return sections
  const dropSections = new Set()
  const keepSections = new Set()
  for (const toolName of keptToolNames) {
    keepSections.add(guidanceSectionName(lookupToolDef(toolName), toolName))
  }
  for (const toolName of droppedToolNames) {
    dropSections.add(guidanceSectionName(lookupToolDef(toolName), toolName))
  }
  for (const [sectionName, toolNames] of Object.entries(SECTION_TOOL_ALIASES)) {
    if (toolNames.some((toolName) => keptToolNames.has(toolName))) keepSections.add(sectionName)
    else if (toolNames.some((toolName) => droppedToolNames.has(toolName))) dropSections.add(sectionName)
  }
  return sections.filter((section) => {
    const sectionName = section?.name
    if (typeof sectionName !== 'string') return true
    if (keepSections.has(sectionName)) return true
    return !dropSections.has(sectionName)
  })
}

/** 查工具定义：优先 agent 的 registry，兜底注入的 ctx.tools。 */
function lookupToolDef(agent, ctx, toolName) {
  for (const registry of [agent?.ctx?.tools, ctx?.tools]) {
    if (registry === undefined || typeof registry.get !== 'function') continue
    try {
      const def = registry.get(toolName, agent)
      if (def !== undefined) return def
    } catch {
      // 忽略该 registry，试下一个
    }
  }
  return undefined
}

export function apply(ctx, config = {}) {
  const allow = new Set(config.allow ?? MAIN_AGENT_ALLOW)
  const includeChildren = config.includeChildren === true
  if (allow.size === 0) {
    throw new TypeError(
      `${name}: configured allow list is empty — refusing to strip every tool from the agent`,
    )
  }
  let warned = false

  // prepend: true 把过滤器放在瀑布最外层，await next() 观察到完整下游结果后再施加白名单。
  ctx.on(
    'system-prompt/assemble',
    async (_assembly, context, next) => {
      const assembled = await next()
      try {
        const agent = context?.agent
        if (agent === undefined) return assembled
        if (isDelegatedChild(agent) && !includeChildren) return assembled

        const tools = Array.isArray(assembled.tools) ? assembled.tools : []
        const filtered = tools.filter((tool) => allow.has(tool?.name))
        const keptToolNames = new Set(
          filtered.map((tool) => tool?.name).filter((toolName) => typeof toolName === 'string'),
        )
        const droppedToolNames = new Set(
          tools
            .filter((tool) => !allow.has(tool?.name))
            .map((tool) => tool?.name)
            .filter((toolName) => typeof toolName === 'string'),
        )
        const sections = filterToolSections(assembled.sections, droppedToolNames, keptToolNames, (toolName) =>
          lookupToolDef(agent, ctx, toolName),
        )
        if (!warned) {
          ctx.logger.info(
            `${name}: tool surface ${tools.length} -> ${filtered.length} tools (allow=${[...allow].sort().join(', ')})`,
          )
          warned = true
        }
        return Array.isArray(assembled.sections)
          ? { ...assembled, tools: filtered, sections }
          : { ...assembled, tools: filtered }
      } catch (error) {
        ctx.logger.warn(`${name}: filter failed, exposing full catalog: ${String(error)}`)
        return assembled
      }
    },
    { prepend: true },
  )

  // registry 级 deny（skill 目录注入）。失败只 warn，不影响模型可见面的过滤。
  const disposers = []
  ctx.on('agent/created', ({ agent }) => {
    if (agent === undefined) return
    if (isDelegatedChild(agent) && !includeChildren) return
    try {
      const tools = agent?.ctx?.tools
      if (tools === undefined || typeof tools.restrict !== 'function') return
      const deny = MAIN_AGENT_REGISTRY_DENY.filter(
        (name) => !allow.has(name) && tools.get(name, agent) !== undefined,
      )
      if (deny.length === 0) return
      disposers.push(tools.restrict({ deny }))
      ctx.logger.info(`${name}: registry deny: ${deny.sort().join(', ')}`)
    } catch (error) {
      ctx.logger.warn(`${name}: registry deny failed, skill catalog may inject: ${String(error)}`)
    }
  })
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      for (const dispose of disposers.splice(0)) {
        try {
          dispose()
        } catch {
          // best-effort lift on plugin unload
        }
      }
    }, `${name}: registry deny lift`)
  }
}
