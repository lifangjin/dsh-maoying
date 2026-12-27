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

/**
 * 主编（主 agent）白名单（纯数据数组，导出给 index.mjs 在 ≥0.3.0-rc.3 宿主
 * 组装 preset 时注入 `tool-registry-native` 根白名单——那才是宿主真正按名
 * 过滤模型可见工具面/执行面的机制；本文件里的 assembly.tools 过滤只对
 * ≤0.2.1-rc.1 旧宿主（瀑布仍带 tools）有效）。未挂载的工具自然缺席，不报错。
 */
export const MAIN_AGENT_ALLOW = Object.freeze([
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
  'pwsh',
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
 * 宿主插件直接注册（不走工具 defineTool 的 guidance）的 prompt section 名
 * 到所属工具名的映射。这类 section 不会随工具被根白名单/registry 隐藏而自动
 * 消失，需要按 section 名裁：
 *   - `computer-use:dsh-cua`：0.3.0-rc.3+ 默认挂载的 Computer Use，非 ptc preset
 *     的每个 Agent 拿到 `cua_run_code` 工具与这条 section（raw 的 ptc 是 `cua`）；
 *   - `tool:goal` / `tool:jobs` / `tool:subagent` / `tool:bash` / `tool:pwsh` /
 *     `tool:web_search` / `tool:web_fetch`：宿主工具包直接 systemPrompt.section
 *     注册，section 后缀常与工具名不同（tool:goal 属 create_goal/get_goal/
 *     update_goal；tool:jobs 属 job_*；tool:subagent 属 send_message/list_agents/
 *     interrupt_agent）。
 */
const SECTION_TOOL_ALIASES = {
  'computer-use:dsh-cua': ['cua', 'cua_run_code'],
  'tool:goal': ['create_goal', 'get_goal', 'update_goal'],
  'tool:jobs': ['job_output', 'job_list', 'job_kill'],
  'tool:subagent': ['send_message', 'list_agents', 'interrupt_agent'],
  'tool:bash': ['bash'],
  'tool:pwsh': ['pwsh'],
  'tool:web_search': ['web_search'],
  'tool:web_fetch': ['web_fetch'],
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
 * 裁掉被白名单剔除工具的 prompt section。共享 section 只要还有任一保留工具
 * 引用就保留；被剔除工具独占的 section 才裁。
 * 宿主 ≥ 0.2.2 起 `system-prompt/assemble` 的 assembled 不带 tools（tools 由
 * provider 单独收集），所以不能只按 dropped 列表裁：改为以 allow 为准——
 *   ① allowed 工具的 definition guidance.section（lookup 成功时）全保留；
 *   ② SECTION_TOOL_ALIASES：别名任一属工具在 allow 里就保留，否则裁掉；
 *   ③ 其余 `tool:<name>` section：后缀 <name> 在 allow 里保留；lookup 完全
 *     不可用（无任何定义可解析）且旧宿主也没给 tools 列表时保守不裁（fail-open）。
 * 非工具 section（persona / agent-instructions / subagent:identity / plan:* 等）
 * 原样透传。
 */
function filterToolSections(sections, allow, droppedToolNames, keptToolNames, lookupToolDef) {
  if (!Array.isArray(sections)) return sections
  const dropSections = new Set()
  const keepSections = new Set()
  let resolvedAny = false
  for (const toolName of keptToolNames) {
    const def = lookupToolDef(toolName)
    if (def !== undefined) resolvedAny = true
    keepSections.add(guidanceSectionName(def, toolName))
  }
  for (const toolName of droppedToolNames) {
    dropSections.add(guidanceSectionName(lookupToolDef(toolName), toolName))
  }
  for (const [sectionName, toolNames] of Object.entries(SECTION_TOOL_ALIASES)) {
    if (toolNames.some((toolName) => allow.has(toolName))) keepSections.add(sectionName)
    else dropSections.add(sectionName)
  }
  return sections.filter((section) => {
    const sectionName = section?.name
    if (typeof sectionName !== 'string') return true
    if (keepSections.has(sectionName)) return true
    if (dropSections.has(sectionName)) return false
    if (sectionName.startsWith('tool:')) {
      if (allow.has(sectionName.slice('tool:'.length))) return true
      // 共享/别名 section 已处理完；剩余 tool:<name> 默认归属不存在的工具名即裁，
      // 但 lookup 全失败且旧宿主未给 tools 列表时保守放行。
      return !resolvedAny && droppedToolNames.size === 0
    }
    return true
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

        const tools = Array.isArray(assembled.tools) ? assembled.tools : null
        const filtered = tools === null ? null : tools.filter((tool) => allow.has(tool?.name))
        const keptToolNames = new Set(
          filtered !== null
            ? filtered.map((tool) => tool?.name).filter((toolName) => typeof toolName === 'string')
            : [...allow],
        )
        const droppedToolNames = new Set(
          tools === null
            ? []
            : tools
              .filter((tool) => !allow.has(tool?.name))
              .map((tool) => tool?.name)
              .filter((toolName) => typeof toolName === 'string'),
        )
        const sections = filterToolSections(
          assembled.sections,
          allow,
          droppedToolNames,
          keptToolNames,
          (toolName) => lookupToolDef(agent, ctx, toolName),
        )
        if (!warned) {
          ctx.logger.info(
            `${name}: tool surface ${filtered === null ? 'host-provided' : `${tools.length} -> ${filtered.length}`} (allow=${[...allow].sort().join(', ')})`,
          )
          warned = true
        }
        const filteredOut = filtered === null ? {} : { tools: filtered }
        return Array.isArray(assembled.sections)
          ? { ...assembled, ...filteredOut, sections }
          : { ...assembled, ...filteredOut }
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
