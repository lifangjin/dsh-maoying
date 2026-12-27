# dsh-maoying（毛颖）设计文档

网文创作辅助 DSH 插件。以 MIT 发布。

命名：毛颖，典出韩愈《毛颖传》——毛笔拟人得名「毛颖」。

## 1. 核心洞察与架构

常见 AI 小说工具的链路是 LLM → function calling（30+ 工具）→ Express API → SQLite；毛颖走 DSH 里天然更省的一条：

```
maoying:  agent → glob/grep/read/edit/write → 工作区 novel/ 结构化文件
```

小说项目 = 一个结构化 markdown/YAML 目录。查「所有未回收伏笔」就是 grep foreshadows.yml，无需 API 层与数据库；人可直接改文件、git 可版本化。

插件形态（一期，无 UI 面板）：

```
dsh-maoying/
  package.json            # name: dsh-maoying, engines: dsh >=0.1.7 <0.5, type: module
  cordis.patch.yml        # bundle insert → 挂载 index.mjs（启动时安装预设）
  index.mjs               # cordis 插件：启动时 ensurePresetInstalled（幂等）
  icon.svg
  presets/maoying/        # 预设源（会被复制到 ~/.dsh/.agent-presets/maoying/）
    preset.yml            #   name/description/order
    agent.cordis.yml      #   完整组合：主编人设 + 5 角色委派 + 工具行（v1 内联形状）
    agent.cordis.v2.yml   #   v2 AgentPreset 组合源（0.2.1-rc.2+ 用；不复制，插件目录直读）
    restrict.mjs          #   主编/角色白名单数据 + prompt section 裁剪（工具面由 ≥0.3.0-rc.3 安装器注入的 tool-registry-native allow 根真正收窄）
    delegation-labels.mjs #   委派标签带角色显示名（tools/pre-execute 瀑布）
  bin/maoying.mjs         # CLI：init / stats / index / export / brief / check
  templates/novel/        # init 脚手架模板
  docs/                   # design.md（本文）、spec.md（数据规范）
```

### 安装机制

1. `dsh plugin --profile web add dsh-maoying`：包经 pnpm 装进 profile，包内 cordis.patch.yml 声明 bundle insert（`- insert: [- id: maoying-installer, name: dsh-maoying]`），boot 时并入补丁树。
2. index.mjs（cordis 插件 main）启动时执行 ensurePresetInstalled：
   - 解析 dsh home（`DSH_HOME` 或 `~/.dsh`）；
   - 把 `presets/maoying/` 四个文件复制到 `<home>/.agent-presets/maoying/`（内容或版本变化即覆盖，写入 `.installed-version` 标记）；
   - 写 patch 托管块（`# --- dsh-maoying preset managed (auto-generated; do not edit) ---` 起止标记），写入层随环境选择：默认 home 层 `<home>/cordis.patch.yml`；Android compat 壳（每次启动会把 home 层 patch 重写坏，issue #1）或 `DSH_MAOYING_PATCH_LAYER=profile` 时改写 profile 层 `<home>/profiles/<name>/cordis.patch.yml`（壳不碰 profile 层，每次 boot 补写自愈）并清掉 home 层遗留托管块防双声明；写前整文件 YAML 自检，块外有结构性坏行时拒绝写盘只 warn。内容为声明行：

     ```yaml
     - insert:
         - id: preset-maoying
           name: '@deepseek-ai/dsh-agent-preset'
           config:
             id: maoying
             name: "毛颖创作"
             description: <preset.yml description>
             order: 6
             plugins: <agent.cordis.yml 解析后的完整数组>
     ```

   - 全程幂等：标记块已存在且版本一致则跳过；不一致则整块替换。YAML 解析/序列化运行时从 dsh home 惰性借宿主自带的 `yaml` 包（lib/yaml-loader.mjs 多级探针），借不到回退内置极简解析（JSON 单行回退同样合法 YAML）——仓库零 npm 依赖，dependencies 恒为空。
   - 按宿主版本自动选委派行形状：≥0.2.1-rc.2 写 v2 AgentPreset 六行块（agent.cordis.v2.yml），确知 <0.2.1-rc.2 写 v1 内联单行块；宿主版本完全未知（五级探针全败）时不写声明行、预设文件照落走 partial 自愈（下次启动版本可读时自动补写）——绝不把可能已 ≥0.2.1-rc.2 的宿主声明成 v1 内联。宿主升降级重启即整块切换，不再需要任何降级提示（形态依据见 §8，支持面见 §6）。
3. 卸载 `dsh plugin remove dsh-maoying` 后：bundle 行消失，托管块与 .agent-presets/maoying/ 需手动删（README 写明两条 rm 命令）。

## 2. 功能裁决（一期范围）

| 功能 | maoying 一期 | 载体 |
|---|---|---|
| 项目管理（类型/篇幅/语言） | novel/project.yml | 文件规范 |
| 7 阶段工作流状态机 | 保留，写 project.yml phase | 主编人设 |
| Writing 6 步写作法 | 保留改写 | 主编人设（委派映射：大纲→outline、正文→write、审稿→review） |
| Collab 4 步共创 | 保留改写 | 主编人设 |
| 五维叙事字段 | 保留（章节 frontmatter 五键） | 文件规范 |
| 角色卡 + 出场记录 | characters/*.md；出场记录入 memories.yml（category: appearance） | 文件规范 |
| 世界观 / 科学设定三色 | world/*.md、science/*.md（label: known/extrapolation/hypothesis） | 文件规范 |
| 伏笔状态机 | foreshadows.yml（planted/progressing/resolved/abandoned + 预期回收章节 + 优先级） | 文件规范 |
| 时间线 / 叙事记忆（promise）/ 线索板 | timeline.yml / memories.yml / clue-board.yml | 文件规范 |
| 人物关系图可视化 | relations.yml 纯数据（一期无图） | 文件规范 |
| 上下文注入（全量角色+章节+伏笔） | 改为分层门控按需读：常驻项（project/style/主角卡/金手指与核心冲突条目/活跃伏笔）恒读，其余角色卡与 world 条目写到谁读谁、长条目只读 `## 锚点` 段；主编先读 index.yml 概览，写到哪章读哪章的上下文（前章结尾+该章大纲+出场角色卡+活跃伏笔） | 主编人设纪律 |
| AI 工具集 function calling | 天然消失（agent 直接用文件工具） | DSH 架构红利 |
| 一致性检查（冲突/时间线/伏笔/设定 + 连贯六维） | review 角色（审校）：一致性扫描 + 审稿清单 | 委派角色 |
| 导出 EPUB/MD/TXT | **已交付**：`maoying export`（见 §8）；HTML 从未规划 | CLI |
| Token 用量统计 | 无需（DSH 自带） | — |
| Web 管理面板 | **三期** | — |
| 素材考据调研 | **research 角色**：web 检索历史/地理/专业素材，笔记落 novel/research/ | 委派角色（DSH 差异化优势） |

## 3. novel/ 数据规范（决策定稿）

```
novel/
  README.md            # 数据规范速查（init 时从模板生成；主编不确定格式时读它）
  project.yml          # title/author/genre/length/language/phase/mode/description
  index.yml            # 派生导航（maoying index 重建；每卷一行汇总，主编每次开工先读）
  index/               # 派生卷片（index/<卷id>.yml 章级明细 + orphans.yml；写到哪卷读哪片，不整读）
  volumes.yml          # - {id: v01, title, summary, chapters: "001-020"}
  chapters/
    v01-c001.md        # frontmatter: volume/num/title/status/summary + 五维键；
                       #   正文在 body。status: pending|writing|review|accepted
  characters/
    <slug>.md          # frontmatter: name/age/gender/role(protagonist|antagonist|supporting|minor)/
                       #   appearance/personality/background/motivation/arc/psychology/markers[]/可选 never_do[]；body 为备注
  world/
    <slug>.md          # frontmatter: category(地点|组织|概念|事件)/tags[]；body 为描述
  science/
    <slug>.md          # frontmatter: label(known|extrapolation|hypothesis)/references[]；body
  relations.yml        # - {a, b, type, description, intensity: 1-5, started, ended}
  foreshadows.yml      # - {id: fs-001, title, status, priority, planted_chapter,
                       #    expected_resolve, resolved_chapter, notes}
  timeline.yml         # - {year, title, description, importance: 1-5, chapter}
  memories.yml         # - {category: character|location|item|event|promise|appearance|arc|other,
                       #    content, source_chapter}
  clue-board.yml       # - {kind: clue|red-herring|deduction|question, content,
                       #    related_chapter, resolved: bool}
  research/            # research 角色考据笔记落这里（<topic>.md）
  exports/             # maoying export 导出产物（默认 <dir>/exports/，--out 可改）
```

要点：五维字段键名用英文（cognitive_frame / emotional_anchor / world_texture / suspense / interpersonal_tension，YAML 工具安全），值中文；章纲 markdown 正文（作者可读文本）只写中文标签（认知框架/情感锚点/世界质感/悬念/人际张力，台账字段同），英文键名不出现在其中；模板文件内注释给中文说明。frontmatter 用 `---` 围栏。所有 yml 顶层是数组或平键，禁止深嵌套——grep 友好。

## 4. 编排预设：主编 + 五帮手

主 agent = 主编（创作总监），带方法论人设；重活委派：

| toolName | 角色 | 干什么 | backgroundMode | 工具面（toolFilter.allow） |
|---|---|---|---|---|
| outline | 大纲师 | 卷章规划、章节大纲+五维字段 | continuable | read read_image glob grep write edit bash skill ask_user_question todo_write |
| draft | 写手 | 章节正文（按大纲写、衔接前章、回报设定变更） | continuable | read read_image glob grep write edit bash skill ask_user_question todo_write |
| review | 审校 | 审稿清单 + 一致性扫描（冲突/时间线/伏笔/设定 + 连贯六维，只读、出报告不改稿） | one-shot | read read_image glob grep skill todo_write ask_user_question |
| lore | 设定管理员 | 章节/角色/世界观/伏笔/时间线/记忆/线索板维护，出场记录与伏笔状态推进 | continuable | read glob grep write edit bash skill ask_user_question todo_write |
| research | 素材调研员 | 联网考据（历史/地理/专业领域），笔记落 novel/research/ | one-shot | web_search web_fetch glob grep read write bash ask_user_question todo_write |

主编工具面（restrict.mjs 的 `MAIN_AGENT_ALLOW`）：outline draft review lore research + send_message list_agents interrupt_agent + glob grep read read_image bash pwsh + todo_write ask_user_question get_goal create_goal update_goal exit_plan_mode job_output job_list job_kill + write edit（主编亲笔小修小补不过委派；`pwsh` 是 Windows 下 tool-pwsh 注册的工具名，与 bash 按平台互斥，白名单两者都放行）。写手委派以 toolName: draft 注册（#2：委派行会注册 prompt section `tool:${toolName}`，与 tool-fs 的 tool:write 同 scope 撞名会让整个 preset 拒绝挂载；委派名避开 tool-fs / tool-fs-search 的工具名集合 {read, write, edit, glob, grep}），'write' 只指文件写工具，一名双义已解除。registry deny: ['skill']（堵 ~1.3k 技能目录注入）。

注意：toolFilter.allow 一律不放 mcp__* 工具（子代理创建时 tools.restrict 校验名字必须在注册面，MCP 是否挂载是 host 事实，硬编码会让未装 tavily 的宿主直接建不出子代理）；skill 仅用于按 persona 加载 maoying-* 方法论技能（审校同样只读不改）。

v2 角色 preset 另有自己的 `maoying-restrict` 行（`name: ./restrict.mjs`，`config.includeChildren: true`，`allow` = 该角色工具行能力集合）：v1 的 per-child `toolFilter` 在 v2 没有等价机制，宿主根级注入的工具（0.3.0 起默认挂载的 Computer Use、plan-mode 的 exit_plan_mode 等）会漏进子代理。真正按名收窄工具面的机制是原生工具根：宿主 ≥0.3.0-rc.3 时安装器 composeManagedRows 在 6 张 preset 的 plugins 首位注入 `id: tool-registry-native` / `@deepseek-ai/dsh-tool-registry-native` 行，`config.allow` 取主编 `MAIN_AGENT_ALLOW` 或该角色 `maoying-restrict.config.allow`——根同时过滤 get/getAll（模型可见声明 + 执行），覆盖 inherited 与 Agent 自身 scope 注册的工具；`tools.restrict({allow})` 只约束 inherited 工具（Agent own 的 cua_run_code 不受约束），且 allow 名必须是 inherited 可提供的，不能通用。`restrict.mjs` 仍保留两层职责：① `system-prompt/assemble` 上按 allow 裁宿主直注的 prompt section——`computer-use:dsh-cua`（工具 cua/cua_run_code）、`tool:goal`（create_goal/get_goal/update_goal）、`tool:jobs`（job_*）、`tool:subagent`（send_message/list_agents/interrupt_agent）、`tool:bash`、`tool:pwsh`、`tool:web_search`、`tool:web_fetch`；allowed 工具的 `guidance.section` 保留，共享 section 只要还有任一保留工具引用就保留；宿主 ≥0.2.2 的 assemble 瀑布不带 tools，故按 allow 归属判断而非只依赖 assembled.tools 列表（旧宿主仍兼容过滤 assembly.tools）。② `agent/created` 上对 `skill` 做 registry deny（不走 guidance，独立目录注入）。v1 内联形状不挂该行。

delegation-labels 静态角色名映射：{outline: 大纲师, draft: 写手, review: 审校, lore: 设定管理员, research: 素材调研员}。

## 5. 主编人设（核心 IP，中文）

persona prefix 内容骨架（agent.cordis.yml 内联，中文书写）：

1. **身份**：网文主编/创作总监，管 project 目录 novel/，重活委派五帮手，自己只做规划、衔接、验收、状态推进。
2. **开工纪律**：先读 novel/project.yml + index.yml 导航 + style.md（若有），章级明细在 index/ 卷片、写到哪卷读哪片不整读；不确定文件格式读 novel/README.md；取上下文分层门控：常驻项恒读（project.yml/style.md/主角卡/金手指与核心冲突条目/活跃伏笔），按需项出场才读（其余角色卡与非核心 world 条目，长条目只读 `## 锚点` 段），跨卷剧情先读 memories.yml 的 arc 卷摘要；不全量读章节，写到哪章读哪章上下文（前章结尾 ~1500 字 + 该章 frontmatter + 按需角色卡 + 活跃伏笔节选）。
3. **七阶段状态机**（每阶段推进写 project.yml phase）：idea 选题 → setting 设定 → outline 大纲 → writing 写作 → review 审阅 → consistency 一致性 → export 导出。每完成一个里程碑必须推进 phase 并告知用户。
4. **Writing 六步法**（逐章循环）：
   ① 衔接检查：读前章结尾，确认无断裂；
   ② 委派 outline 出/改本章大纲（含五维字段），主编过目；
   ③ 委派 draft 写正文（写手人设要求：按大纲覆盖五维、不写崩人设、章尾留钩子），status→writing；
   ④ 委派 review 审稿（清单：语言/节奏/人设符合/不剧透/伏笔推进合理/前后矛盾/风格符合），status→review；
   ⑤ 审稿问题回 draft 修（continuable 就地续修）或主编微调；
   ⑥ 定稿维护（原子动作）：委派 lore 一次跑完章纲对照结论（共创模式）+ 五本账（memories/timeline/relations/foreshadows/clue-board）+ `maoying index` 重建概览 + 一致性核对，全部落盘后 status→accepted；中途断了汇报缺口清单再续。
   循环检查：还有非 accepted 章节 → 回 ①。
5. **Collab 四步共创**（新书冷启动）：设定共创（最小设定集逐项对齐 + 世界观与核心角色卡落盘，设用户拍板点）→ 分卷规划（volumes.yml + 各卷 summary，设用户拍板点）→ 前三章交付（机械自检设定件齐备后走黄金三章：第一章立世界观钩子、第二章立主角动机、第三章立核心冲突）→ 交接循环写作（切 Writing 六步法）。
6. **简短确认即执行（分级）**：逐章滚动中用户回「ok/可以/继续」直接推进下一步，不再复述确认；冷启动里程碑（设定共创、分卷规划）是方向性拍板点，须列决策点等用户实质回应。
7. **设定变更上报**：写手回报的临场设定变更（新角色/新地点/伏笔异动）必须经 lore 落盘才算数；发现与既有设定冲突，先停笔报告主编。
8. **失败处理**：委派失败按 DSH 委派 SOP（diagnose by stop reason，max-tokens 拆章，refusal 换路）。

各帮手 persona 一段话（内联在各委派行），写明本行工具纪律与回报格式（如 review 固定输出一致性扫描表格（含连贯六维） + 清单勾选）。

## 6. 兼容面

- 支持：DSH 0.1.7 – 0.2.1-rc.1（patch 声明行 + 内联委派行形状）。
- 0.2.1-rc.2+：dsh-tool-subagent 拒内联 persona/toolFilter——**已适配**：安装器按宿主版本自动切换 v1 内联 / v2 AgentPreset 形状，见 §8 与 README「兼容面」。
- 0.2.2-alpha.2+：`@deepseek-ai/dsh-tool-subagent-control` 删除 `./list-agents` 子路径导出，list_agents 并入主导出——**已适配（issue #7）**：v2 组装时按宿主版本剥离主编 preset 的 tool-subagent-list-agents 行（hostMergedSubagentListAgents ≥ 0.2.2-alpha.2）；旧行在 0.2.2+ 模块解析失败，注册表审计把整张主编 preset 判 broken、从选择器消失（0.2.2-rc.1 真机复现：startup 日志 `agent preset maoying: tool-subagent-list-agents …: never started`，剥离后 warn 消失、主预设恢复挂载）。
- 0.3.0-rc.1+：三处**已适配**。①声明区间拓宽——宿主按 `engines.dsh` 严格判兼容（`<0.3` 被解析为 `<0.3.0-0`，rc 版本不满足，整包 bundle 在启动时被 skip），`engines.dsh` 与 peer 现为 `>=0.1.7 <0.5`。②`dsh-tool-fs` 的 `applyPatch` 默认值由 `false` 改为「跟随 resolved edit」——v1/v2 全部 `tool-fs` 行显式 pin `applyPatch: false`，否则未关 edit 的角色行会新长出 `apply_patch` 工具与 `tool:apply_patch` prompt section。③`restrict.mjs` 裁掉宿主直注的 prompt section（`computer-use:dsh-cua`、`tool:goal`、`tool:jobs`、`tool:subagent` 等；共享 section 保留）——此前只过滤 tools、不过滤 section，主编会出现「有工具指引、无工具可调」。0.3.0-rc.1 实测：组合产物 6 行与 0.2.2-rc.5 逐行一致，Config schema、工具名集合、槽位契约零差。
- 0.3.0-rc.3：Web bundle 新增 `cua.patch.yml` 默认挂载 Computer Use（macOS/Windows），`dsh-cua` 给非 `ptc` preset 的每个 Agent 在自身 scope 注册 `cua_run_code` 工具与 `computer-use:dsh-cua` section——**已适配**：v2 五张角色 preset 带 `maoying-restrict` 白名单行（`includeChildren: true`，allow = 角色工具行能力）；≥0.3.0-rc.3 宿主由安装器给 6 张 preset 注入 `tool-registry-native` allow 根（主编 = MAIN_AGENT_ALLOW，角色 = restrict.allow），`cua_run_code`、`exit_plan_mode` 等 Agent own 工具与 inherited 工具一并按名收窄；`restrict.mjs` 按 allow 裁宿主直注 section（含 CUA）。0.3.0-rc.2 及更早不注入根行（无 allow 配置/无包）。`applyPatch` 语义在 rc.3 未变（仍 `config.applyPatch ?? config.edit`），既有 pin 继续有效。（说明：0.2.2 起 assemble 瀑布不带 tools，0.1.44 及之前对 `assembly.tools` 的过滤与仅按 dropped 列表的 section 裁剪在真实宿主上并不生效；本次修订起改用原生根 allow + 按 allow 归属裁 section 修正。）
- 0.4.0-rc.1：workspace 存储域升 v3，`Workspace.path` / `status()` 移除，目录归 `defaultEnvironmentId` 对应的 environment 资源（`workspaceRegistry.environments.get(id).resources` 或 `mainDirectory(id)`）——**已适配**：`lib/panel-core.mjs` 新增 `workspaceRootPaths(entry, registry)`，`listWorkspaces`、`resolveNovelRoot` 与 index.mjs 的 `workspaceRoots`（错误脱敏）共用；旧宿主 `path` 仍优先，新宿主逐目录展开（多目录 environment 各出一行，名称取 `Workspace.title`）。`engines.dsh` / peer 放宽为 `>=0.1.7 <0.5`（`<0.4` 等价 `<0.4.0-0`，0.4.0-rc.1 不满足）。0.4.0-rc.1 静态对照其余 28 个接触面包：`system-prompt/assemble`、`tools/pre-execute`、`tools.get/restrict`、`agent/created` payload、Session header、sidebar.footer.action / sidebar.right.pane.tab 槽位合同、sidebarRight/registry 方法、primitives 图标、dsh.client manifest 与 `/plugins/<id>/client.js` URL 形状、预设引用的 19 个包与全部 config 键均未破坏。**compaction-basic 注意**：0.4.0 默认 `headroomTokens` 32768、`thresholdRatio` 0.9、新增 `minSummaryTokens`（默认 `min(16384, maxTokens)`）；本插件显式 0.8/8192 仍合法，但 `contextWindow ≤ 32768` 的路由会抛 `TargetPressureConfigError`，需显式调低 `headroomTokens`（如 16384）或换更大窗口模型（仅文档说明，未改预设）。
- ≤0.1.6 目录扫描轨道：不做（已淘汰）。
- 当前开发宿主：0.2.0-rc.2（内联形状 OK）；issue #7 复现环境：npm 暂装 @deepseek-ai/dsh@0.2.2-rc.1 + dsh-base/dsh-web-app/dsh-headless@0.2.2-rc.1 假 home（DSH_HOME 指向）真机启动验证；0.3.0 适配为 tarball 实差 + 组合逻辑实测（未装 0.3.0 运行时做端到端启动）。

## 7. CLI（bin/maoying.mjs，零依赖 node:fs）

- `maoying init [dir]`：从 templates/novel/ 脚手架生成 novel/（已存在文件跳过，绝不覆盖），README.md + 各 yml 带中文注释示例。
- `maoying stats [dir]`：逐章与总字数（CJK 计数）、状态分布、phase 展示。
- `maoying index [dir]`：从 chapters/ 重建 index.yml 导航与 index/ 卷片（导航每卷一行汇总；卷片收章级明细：卷/章/标题/状态/字数/一句话梗概，含过期卷片清理）。
- `maoying export [dir]`：导出全书为 md / txt / epub（默认 md；`--out` 改输出目录，缺省 `<dir>/exports/`；同名自动加序号不覆盖）。
- `maoying brief [dir] <chapter>`：组装单章写作卡（章纲 + 前章结尾 + 出场角色卡 + 活跃伏笔）；`--out <文件>` 落盘，缺省打到 stdout。
- `maoying check [dir]`：静态体检（不调模型），与面板/规范同一套规则（frontmatter 完整性、枚举、章号、伏笔引用、时间线年份、关系卡引用、phase 阶段就绪判据）。
- 主编人设里写明：定稿维护后由 lore 角色直接重写 index.yml（文件规范写明格式），CLI `maoying index` 仅供人工兜底；stats / init 供人工使用。

## 8. 二期路线

- ✅ **技能包（黄金三章/爽点节奏/审校清单/伏笔管理）**——已做：skills/ 四目录随包分发，安装器复制到 `<home>/skills/maoying-*`（逐字节比较幂等 + .installed-version 标记，见 index.mjs installSkills）。
- ✅ **导出（MD/TXT/EPUB）**——已做：`maoying export [dir] --format md|txt|epub [--out <目录>]`；EPUB 由 lib/epub.mjs 零依赖打包（手写 stored zip + CRC32 表格法，EPUB 3 最小合法结构）。
- ✅ **0.2.1-rc.2+ AgentPreset 形态适配**——已做：presets/maoying/agent.cordis.v2.yml（主编 + 5 角色 preset 的 v2 组合源）+ index.mjs composeManagedRows 按宿主版本双形态切换（v1 内联 / v2 AgentPreset，宿主升降级重启即整块换形状；防漂移由 test/composition.test.mjs 逐字节断言，见 README「兼容面」）。
- ✅ **0.2.2+ list-agents 行剥离（issue #7）**——已做：index.mjs hostMergedSubagentListAgents 版本门（≥ 0.2.2-alpha.2）+ composeManagedRows 组装时 stripMergedSubagentListAgents 剥行；v2 组合源保持 ≤ 0.2.1 形状不动（双源逐字节防漂移），剥离只发生在组装产物；安装日志注明剥离。
- ✅ **Web 创作台面板**——已做：/api/maoying/* 二十三条路由 + 左侧栏入口 + 会话中栏全页面板，九视图（概览（含书稿元信息编辑）/章节/角色/伏笔看板/关系图/时间线/设定/写作风格/索引板）；设计与契约见 docs/creator-panel.md。

## 9. 五期：共创模式（作者亲笔稿）

定位：作者自己写正文，毛颖从「代笔」转「备料 + 审稿 + 记账」。P0 改流程与规范，P1 补工具。

### 9.1 模式开关

project.yml 加 `mode` 字段：`ai-draft`（默认，现状）/ `co-write`（逐章指派谁写）/ `author-draft`（全书作者写）。章节 frontmatter 可选 `writer: author | ai`（co-write 下用；缺省按 mode 推）。

### 9.2 主编共创流程（author-draft / co-write 的 author 章）

- **永不代写**：主编不产出章节正文，不委派 draft 写 author 章；
- 循环：大纲师出下一章章纲 → 作者自写 → 作者交稿（贴文或说「第 X 章写完了」）→ 主编收稿：review 意见清单 + lore 账本回填 + 重建 index.yml + 汇报本章伏笔/时间线变动 → 出再下一章章纲；
- co-write 下主编动笔前必须问清本章归谁；author-draft 下 draft 角色闲置是正常态。

### 9.3 章纲 outlines/

`novel/outlines/vXX-cXXX.md`，**纯 markdown 无 frontmatter**（作者编辑器里打开不碍眼）：本章目标、节拍、出场角色、需埋/需收伏笔、与前章接口、章尾钩子（独立成 `## 钩子` 节：钩子类型 + 内容，类型对照 maoying-beat-pacing 钩子类型库）。大纲师产物、作者创作输入、review 收稿时的对照基准。不入 index.yml，面板与 brief 现查现拼。

### 9.4 账本回填（lore 收稿流程）

作者正文偏离章纲是常态，账本必须跟正文走：lore 读新稿 → 提取**实际发生**的伏笔埋设/回收、时间线事件、新关系、承诺线、线索 → 更新五本账；foreshadows.yml 条目加可选 `source: plan | backfill`（缺省 plan，回填的标 backfill）。使用约定：novel/ 纳 git，账本变动看 diff。

### 9.5 作者稿圣域（全部模式生效）

- `chapters/` 正文唯作者可改；agent 在 author-draft / co-write 的 author 章上只许动 frontmatter 的 summary / 五维字段，且以建议为先；
- review 输出意见清单，不改稿（工具面本就只读，人设立规矩）；
- ai-draft 章节不受此限（write 照旧）。

### 9.6 P1 工具

- `maoying brief <dir> <章号>` 写作卡：章纲 + 前章结尾约 1500 字 + 出场角色卡 + 活跃伏笔节选，打成一个 md（stdout 或 --out）。给作者带去任意编辑器/其他 AI；
- `maoying check <dir>` 静态体检（**不调模型**——LLM 审校走主编）：frontmatter 完整性、五维缺键、状态枚举、章号/卷号规范、伏笔章号引用存在性、时间线年份乱序、角色卡悬空引用、phase 枚举与阶段就绪判据（outline 起查主角卡/核心反派卡/世界观条目/分卷规划）；
- 面板三件：章节抽屉加章纲对照栏 + 复制文件路径按钮；伏笔看板卡上 `source: backfill` 显示「回填」徽章；章节 tab 顶部「按单写作」区块（有章纲且 status=pending 的章，按序列章纲节选；未建章的孤儿章纲照列——可看章纲全文、一键建章，0.1.15 起）。

## 10. 不做清单（被否方案）

借 dsh-superagent-prototype 的 Rejected concepts 做法，成文记录边界决策，防功能蔓延，也给贡献者立规矩。每条一句理由；要推翻某条，先在 issue 里赢下讨论再动代码。

| 不做 | 理由 |
| --- | --- |
| 数据库 / API 层（SQLite、Express） | 查询形态是 grep 一行的事；人机共读与 git 版本化是硬需求（见 spec.md §0） |
| 主编写正文 / 替帮手写实现方案 | 编排者做技术决策会失真：委派给指针不给转述，事实源永远在原文 |
| 自动发版（tag / Release / npm publish 由 agent 触发） | 发版三连的触发权永远在用户（AGENTS.md 最高纪律） |
| 自动开写正文（observe 之外的 auto 模式） | 正文是创作交付物，方向性动作必须过拍板点；自动化只到「列出将要做什么」 |
| 多书并行 / 每书独立 worktree / worker slot 并发 | 单人单书单会话是当前负载；到多书需求时再评估，不预埋机制 |
| prompt 内硬编码节奏参数 | 风格与节奏归 style.md（用户可改层），persona 只写加载纪律，升级不冲掉用户偏好 |
| 深嵌套 YAML schema | grep 友好、diff 干净是一等约束；从属关系用 slug 引用表达 |
| 面板展示系统健康详情 | 面板只展示「需要人做什么」；健康态不占空间 |
| 跨项目身份映射 / 多 Source 接入 | 单工作区单书；GitHub/飞书接入是 superagent 的域，不是毛颖的 |
