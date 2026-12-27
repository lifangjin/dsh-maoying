/**
 * dsh-maoying — cordis 插件（启动安装器）
 *
 * 机制：
 * `dsh plugin --profile <name> add dsh-maoying` 时，包内 cordis.patch.yml 的
 * bundle insert（id: maoying-installer / name: dsh-maoying）由宿主
 * reconcilePlugins 并入该 profile 的 dsh.profile.bundles；boot 时 cordis 挂载
 * 本文件（main: index.mjs），apply() 里做一次幂等的 ensurePresetInstalled：
 *
 *   1) 解析 dsh home：process.env.DSH_HOME，缺省 os.homedir()/.dsh；
 *   2) 把 presets/maoying/ 四个源文件（preset.yml / agent.cordis.yml /
 *      restrict.mjs / delegation-labels.mjs）复制到 <home>/.agent-presets/maoying/
 *      ——逐字节比较，内容一致不写（避免无谓的 mtime 抖动）；复制完落
 *      .installed-version 标记（本包版本号，从 package.json 读）；
 *   3) 把包内 skills/ 的 maoying-* 技能目录复制到 <home>/skills/<name>/
 *      ——同样逐字节比较、一致不写，每个技能目录落 .installed-version 标记；
 *      只碰 maoying-* 前缀目录，用户自己的技能一个字节都不动；
 *   4) 维护 patch 托管块（起止标记见 MANAGED_BEGIN / MANAGED_END），块内是
 *      dsh-agent-preset 声明行——preset.yml 的 name/description/order 与
 *      agent.cordis.yml 解析出的完整 plugins 数组全部内联。DSH 0.1.7 起宿主
 *      靠这条声明行发现预设；不写它，预设选择器里就不会出现「毛颖创作
 *      (Maoying)」。写入层随环境选择（resolvePatchLayer）：默认 home 层
 *      <home>/cordis.patch.yml；Android compat 壳每次启动会把 home 层 patch
 *      重写坏（把 preset 的 name/description 拍平成缩进错误的声明行，宿主
 *      解析 fatal，issue #1）——命中壳启发式或环境变量 DSH_MAOYING_PATCH_LAYER
 *      =profile 时改写 profile 层 <home>/profiles/<name>/cordis.patch.yml
 *      （壳不碰 profile 层的托管块，每次 boot 补写即自愈），并清掉 home 层
 *      遗留托管块防双声明。写前把最终文件整体 yaml.parse 自检（!!js 先经
 *      preprocessPatchText 中和），块外存在结构性坏行时拒绝写盘只 warn；
 *      托管块外检测到「- id: <预设显示名>」形状的坏行同样只 warn 不动
 *      （那是块外用户内容，安装器绝不替用户删）。
 *
 * 幂等语义：托管块已存在、.installed-version 与当前版本一致、且块内容与本次
 *   生成的文本逐字节一致 → 跳过；任一不符 → 保住块外用户内容，整块替换；块
 *   不存在 → 文末追加（home 层默认路径的文件不存在则创建，带一行头注释说明
 *   这是 home 级 patch 层；profile 层等自定义 patchPath 的新文件不写头注释）。
 *   内容比对是版本比对之外的兜底：开发检出（link 安装）改了预设源而没改版本
 *   号时，重启照样换新，不会带着旧组合过夜。
 *
 * 形态选择（双形状）：生成内容 = f(宿主版本, 插件版本)。宿主 ≤ 0.2.1-rc.1 用
 *   v1 内联形状（agent.cordis.yml，1 条声明行，委派行内联 persona/toolFilter）；
 *   ≥ 0.2.1-rc.2 用 v2 AgentPreset 形状（agent.cordis.v2.yml，6 条声明行——
 *   主编 preset + 5 张角色 preset，委派行以 agentPreset 指向角色 preset，该版
 *   本起 dsh-tool-subagent 拒绝内联形状）；≥ 0.2.2-alpha.2 额外剥离主编 preset
 *   的 tool-subagent-list-agents 行（0.2.2 把 list_agents 并进 control 主导出，
 *   旧行会拖垮整张主编 preset，issue #7）。宿主升降级后重启即整块切换，无需
 *   重装插件（见 composeManagedRows）。版本完全未知（五级探针全败）时不写
 *   声明行、走 partial 自愈——绝不把可能已 ≥ 0.2.1-rc.2 的宿主声明成 v1 内联。
 *
 * YAML：解析与序列化都从 <home>/node_modules 惰性加载 yaml 包（dsh 自带 v2，
 *   本包零 npm 依赖）。agent.cordis.yml / agent.cordis.v2.yml 解析前先中和
 *   `!!js` 表达式——两个文件都只有 process.platform 两种（tool-bash /
 *   tool-pwsh 的 disabled），直接 replaceAll 成 true/false。yaml 包不可用时：
 *   序列化回退为整段 JSON 单行（YAML 1.2 是 JSON 超集，合法）并 warn；解析没
 *   有可靠回退（plugins 数组结构深，手写子集解析器得不偿失），此时只落预设
 *   文件、跳过声明行并 warn——下次宿主启动（yaml 可用）自动补写，自愈。
 *
 * 失败面：全程 try/catch，任何失败只 warn 不抛——安装器绝不能弄死宿主启动。
 *
 * 三期追加（创作台面板，Node 侧）：本文件同时是 /api/maoying/* 前缀路由的
 *   注册点（inject webServer + workspaceRegistry，见 registerCreatorRoutes）。
 *   路由段与安装段彼此独立、各失败各的：路由注册/请求处理失败只 warn，
 *   安装器语义分毫不动。要点：信任围栏、duplicate prefix route 短重试、
 *   限额 JSON 读体、client.css 现读下发、disposer 挂 ctx.effect（宿主对
 *   cordis.patch.yml 的 HMR 热重载会重建插件纤维，路由必须随纤维注销，
 *   否则残留死 handler 报 inactive context，见 apply 内注释）。
 */

import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { getVersionInfo } from './lib/version.mjs'
import { selfUpdate } from './lib/self-update.mjs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  createChapterFromOutline,
  createManagedFile,
  deleteManagedFile,
  listWorkspaces,
  mutateChapterBody,
  mutateChapterStatus,
  mutateForeshadowStatus,
  mutateOutlineBody,
  mutatePhase,
  mutateProject,
  parseStateSnapshot,
  readChapter,
  readManagedFile,
  readOutlineFile,
  readStyleState,
  rebuildIndex,
  resolveNovelRoot,
  saveManagedFile,
  saveStyleText,
} from './lib/panel-core.mjs'
// 静态体检（check 路由）与 CLI check 同源：直接复用 novel-parse 的检查器。
import { checkProject } from './lib/novel-parse.mjs'
import { loadYamlLib, resolveDshHome } from './lib/yaml-loader.mjs'
import { MAIN_AGENT_ALLOW } from './presets/maoying/restrict.mjs'

// loadYamlLib / resolveDshHome 已迁至 lib/yaml-loader.mjs（创作台业务层与
// 安装器共用，避免 panel-core 反向 import 主入口）；这里再导出保住本入口的
// 既有公开 API。
export { loadYamlLib, resolveDshHome }

/** Cordis plugin name used by loader diagnostics. */
export const name = 'maoying-installer'

/**
 * 需要宿主注入的服务：webServer 注册 /api/maoying 前缀路由，
 * workspaceRegistry 提供工作区白名单（path 参数的安全边界）。webRuntime
 * 不进 inject——非 web 部署没有它，经 ctx.get 每请求软探测（见
 * registerCreatorRoutes 内 trustedHostsOf）。
 */
export const inject = ['webServer', 'workspaceRegistry']

/** 插件包根（本文件所在目录）。 */
const PLUGIN_ROOT = path.dirname(fileURLToPath(import.meta.url))

/** 预设 id：目录名与声明行 config.id 同名。 */
export const PRESET_ID = 'maoying'

/** home patch 托管块起止标记（成对出现；只认首对）。 */
export const MANAGED_BEGIN = '# --- dsh-maoying preset managed (auto-generated; do not edit) ---'
export const MANAGED_END = '# --- end dsh-maoying preset managed ---'

/** 声明行挂载的宿主 preset 包名（0.1.7+ 的 agent-preset-registry 组件包）。 */
const PRESET_ROW_NAME = '@deepseek-ai/dsh-agent-preset'
/** v2 声明行的包名别名（注入原生工具根时判定 preset 行）。 */
const AGENT_PRESET_ROW_NAME = PRESET_ROW_NAME
/** 原生工具根包名（≥0.3.0-rc.3 支持 config.allow 白名单）。 */
const NATIVE_TOOL_ROOT_ROW_NAME = '@deepseek-ai/dsh-tool-registry-native'

/**
 * subagent 会话内清点工具（list_agents）的两代挂载形状：
 *   - ≤ 0.2.1-rc.x：独立模块 @deepseek-ai/dsh-tool-subagent-control/list-agents
 *     （子路径导出），委派组里要单独声明一行；
 *   - ≥ 0.2.2-alpha.2：该子路径导出被移除，list_agents 的注册并入
 *     @deepseek-ai/dsh-tool-subagent-control 主导出（apply 末尾自动注册）——
 *     再声明那一行会因模块解析失败整行 never started，注册表审计把整张
 *     主编 preset 判 broken、从选择器消失（issue #7，0.2.2-rc.1 实测复现）。
 * v2 组合源按 ≤ 0.2.1 的形状写（唯一样式来源），组装时按宿主版本剥离旧行。
 */
const SUBAGENT_LIST_AGENTS_ROW_NAME = '@deepseek-ai/dsh-tool-subagent-control/list-agents'

/** 需要落盘的预设源文件（与 presets/maoying/ 一一对应）。 */
const PRESET_FILES = ['preset.yml', 'agent.cordis.yml', 'restrict.mjs', 'delegation-labels.mjs']

/** v2 组合源（AgentPreset 形状，仅宿主 ≥ 0.2.1-rc.2 解析；不落盘，包内直读）。 */
const AGENT_CORDIS_V2_FILE = 'agent.cordis.v2.yml'

/**
 * 新建 home 层 <home>/cordis.patch.yml 时的一行头注释：说明这是 home 级 patch
 * 层。仅默认 home 路径使用——profile 层等自定义 patchPath 的新文件不写头注释
 * （不该自称 home 级）。
 */
const HOME_PATCH_HEADER =
  '# DeepSeek Harness home 级 patch 层（作用于所有 profile）：手工条目可直接追加，各插件的托管块由起止标记维护。'

// ── 小工具 ──────────────────────────────────────────────────────────────────

/** 本包版本号（package.json 的 version）；读不到返回 null。 */
export function pluginVersion() {
  try {
    const pkg = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, 'package.json'), 'utf8'))
    return typeof pkg?.version === 'string' && pkg.version !== '' ? pkg.version : null
  } catch {
    return null
  }
}

/**
 * 中和 cordis 的 `!!js` 表达式（preprocessPatchText 式）。agent.cordis.yml 与
 * agent.cordis.v2.yml 都只有 process.platform 两种表达式（tool-bash / tool-pwsh
 * 的 disabled，v2 里 continuable 三角色的工具行各一对），直接 replaceAll；未来
 * 任一文件新增其他 `!!js` 表达式，必须同步扩充这里，否则 yaml.parse 会告
 * unresolved tag（test/composition.test.mjs 对 v2 有 grep 断言兜底）。
 */
export function preprocessPatchText(text) {
  const isWin = process.platform === 'win32'
  return text
    .replaceAll("!!js process.platform === 'win32'", isWin ? 'true' : 'false')
    .replaceAll("!!js process.platform !== 'win32'", isWin ? 'false' : 'true')
}

/**
 * 逐字节比较复制（预设文件与技能文件共用）：dst 已存在且内容与 src 完全一致
 * 时不写（保住 mtime，二跑零写盘）；读不到/比较失败一律按「不一致」重写。
 * 读/写失败原样抛出，由调用方决定 warn 还是中止——失败语义归调用方。
 * @returns {boolean} 本次是否有复制动作
 */
function syncFileIfChanged(src, dst) {
  let same = false
  try {
    same = existsSync(dst) && readFileSync(dst).equals(readFileSync(src))
  } catch {
    same = false
  }
  if (same) return false
  mkdirSync(path.dirname(dst), { recursive: true })
  copyFileSync(src, dst)
  return true
}

/**
 * .installed-version 版本标记写入（预设目录与技能目录共用）：内容与 version
 * 一致即不重写（mtime 也是产物，少动一次是一次）。标记读不到按过期处理；
 * 写失败原样抛出，warn 文案由调用方按现场拼。
 * @returns {boolean} 本次是否有写入动作
 */
function writeMarkerIfChanged(dir, version) {
  const markerPath = path.join(dir, '.installed-version')
  let current = false
  try {
    current = existsSync(markerPath) && readFileSync(markerPath, 'utf8').trim() === version
  } catch {
    current = false
  }
  if (current) return false
  writeFileSync(markerPath, `${version}\n`, 'utf8')
  return true
}

// ── semver（手写，零依赖）────────────────────────────────────────────────────

/** 解析 major.minor.patch[-prerelease][+build]；解析不了返回 null。 */
export function parseSemver(text) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    String(text ?? '').trim(),
  )
  if (!m) return null
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), prerelease: m[4] ?? null }
}

/** prerelease 逐 token 比较（数字 token 按数值，其余按字典序，数字恒小于字母）。 */
function comparePrereleaseTokens(a, b) {
  const as = String(a).split('.')
  const bs = String(b).split('.')
  for (let i = 0; i < Math.max(as.length, bs.length); i++) {
    const x = as[i]
    const y = bs[i]
    if (x === undefined) return -1 // 前缀更短 = 更小（1.0.0-rc < 1.0.0-rc.1）
    if (y === undefined) return 1
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn) {
      const d = Number(x) - Number(y)
      if (d !== 0) return d < 0 ? -1 : 1
    } else if (xn !== yn) {
      return xn ? -1 : 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

/**
 * semver 全序比较：a<b → -1，a=b → 0，a>b → 1；任一侧解析失败返回 null。
 * prerelease 按 semver 规则：正式版 > 同号 prerelease（0.2.1 > 0.2.1-rc.2）。
 */
export function compareSemver(a, b) {
  const va = parseSemver(a)
  const vb = parseSemver(b)
  if (!va || !vb) return null
  for (const k of ['major', 'minor', 'patch']) {
    if (va[k] !== vb[k]) return va[k] < vb[k] ? -1 : 1
  }
  if (va.prerelease === vb.prerelease) return 0
  if (va.prerelease === null) return 1
  if (vb.prerelease === null) return -1
  return comparePrereleaseTokens(va.prerelease, vb.prerelease)
}

/**
 * 该宿主版本是否已落地内联委派行守卫（≥ 0.2.1-rc.2，含 0.2.1-rc.2 这个
 * prerelease 本身与之后的正式版）：dsh-tool-subagent 自该版起拒绝 config 里
 * 的 persona / toolFilter 键。版本解析不了返回 false（保守侧：不惊扰）。
 */
export function hostRejectsInlineDelegation(version) {
  const c = compareSemver(version, '0.2.1-rc.2')
  return c !== null && c >= 0
}

/**
 * 该宿主版本是否已把 list_agents 并入 dsh-tool-subagent-control 主导出
 * （≥ 0.2.2-alpha.2，含该 prerelease 本身与之后的 rc/正式版）：独立子路径导出
 * ./list-agents 已删除，v2 组合源里的 tool-subagent-list-agents 声明行必须剥离。
 * 版本解析不了返回 false（保守侧：旧行在旧宿主上是必需的，不乱删）。
 */
export function hostMergedSubagentListAgents(version) {
  const c = compareSemver(version, '0.2.2-alpha.2')
  return c !== null && c >= 0
}

/**
 * 该宿主版本是否支持原生工具根的白名单配置（`@deepseek-ai/dsh-tool-registry-native`
 * 的 `config.allow`）：0.3.0-rc.3 起才有（rc.1/rc.2 包在但无 Config，0.2.x 无此包）。
 * 版本解析不了返回 false（保守侧：不注入旧宿主不认识的包/键）。
 */
export function hostSupportsNativeToolAllow(version) {
  const c = compareSemver(version, '0.3.0-rc.3')
  return c !== null && c >= 0
}

/** 宿主包版本：从 <home>/node_modules require('@deepseek-ai/dsh/package.json')。 */
/**
 * 裸读 asar 内文件（零依赖，不依赖 Electron 的 asar fs 补丁）。asar 格式：
 * 头部 [0..4]=pickle 定长、[12..16]=头 JSON 字节数，头 JSON 是文件树（每个
 * 文件带 offset/size），文件区从 16+jsonSize 起按 offset 裸存。桌面应用的
 * 运行时进程里 existsSync(asar 内路径) 行为不可靠（实测探针轨迹：existsSync
 * 为真但 readFileSync 拿不到内容），按字节切是唯一确定性读法。
 * @returns {object|null} 解析后的 JSON；任何一步失败返回 null
 */
function asarReadJson(asarPath, innerPath) {
  let fd = null
  try {
    fd = openSync(asarPath, 'r')
    const head = Buffer.alloc(16)
    if (readSync(fd, head, 0, 16, 0) !== 16) return null
    const jsonSize = head.readUInt32LE(12)
    const header = Buffer.alloc(jsonSize)
    if (readSync(fd, header, 0, jsonSize, 16) !== jsonSize) return null
    let node = JSON.parse(header.toString('utf8'))
    for (const seg of innerPath.split('/')) {
      node = node?.files?.[seg]
      if (!node) return null
    }
    if (node.files || typeof node.offset !== 'string' || typeof node.size !== 'number') return null
    // 桌面壳的 asar 文件区带块对齐位移（实测 +2 字节），头里的 integrity.hash
    // （文件 SHA256）就是权威标尺：读一带余量窗口，滑窗找到哈希命中的精确切片。
    const size = node.size
    const want = typeof node.integrity?.hash === 'string' ? node.integrity.hash : null
    const slack = 64
    const win = Buffer.alloc(size + 2 * slack)
    const base = 16 + jsonSize
    const at = base + Number(node.offset) - slack
    if (readSync(fd, win, 0, win.length, at) !== win.length) return null
    for (let off = 0; off + size <= win.length; off++) {
      if (win[off] !== 0x7b) continue // JSON 必以 { 开头，先粗筛再哈希
      if (want !== null && createHash('sha256').update(win.subarray(off, off + size)).digest('hex') !== want) continue
      try {
        return JSON.parse(win.toString('utf8', off, off + size))
      } catch { /* 哈希没配或解析失败继续滑 */ }
    }
    return null
  } catch {
    return null
  } finally {
    if (fd !== null) { try { closeSync(fd) } catch { /* 关闭失败无所谓 */ } }
  }
}

/** 从 start 向上最多 8 层找最近的 @deepseek-ai/dsh package.json，命中记轨迹 */
function anchorVersion(start, probe, trace) {
  let dir = path.dirname(path.resolve(start))
  for (let i = 0; i < 8 && dir && dir !== path.dirname(dir); i++, dir = path.dirname(dir)) {
    const pkgPath = path.join(dir, 'package.json')
    if (!existsSync(pkgPath)) continue
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
      if (pkg?.name === '@deepseek-ai/dsh' && typeof pkg.version === 'string' && pkg.version !== '') {
        trace.push({ probe, hit: pkg.version, via: pkgPath })
        return pkg.version
      }
    } catch { /* 单个坏 package.json 跳过继续走 */ }
  }
  trace.push({ probe, hit: null })
  return null
}

/**
 * 宿主版本探测（带轨迹）。五级优先，前四级都锚定「当前进程的真实宿主」，
 * home 全局那份（老 CLI 残留，版本可能差几个大版本）只做最后兜底：
 *   ① argv[1]——CLI 下就是 @deepseek-ai/dsh 包内入口；
 *   ② 全 argv 扫描——Electron 主进程常见 argv 里带 app 入口或 .asar 路径；
 *   ③ app.asar 锚定——桌面应用 execPath 反推 Resources/app.asar/dsh（Electron
 *      主进程 fs 可透读 asar）；
 *   ④ Electron app.getVersion()——桌面应用版本即其内置 dsh 版本；
 *   ⑤ home 全局安装兜底。
 * 轨迹经 trace 数组透出（host-debug 路由用），方便现场诊断每级看到了什么。
 */
function collectHostVersion(dshHome, trace) {
  // ① argv[1]
  const argv1 = process.argv?.[1]
  if (typeof argv1 === 'string' && argv1 !== '') {
    const hit = anchorVersion(argv1, 'argv[1]', trace)
    if (hit) return hit
  } else {
    trace.push({ probe: 'argv[1]', hit: null, note: 'argv[1] 缺席' })
  }
  // ② 全 argv 扫描
  let scanned = 0
  for (const arg of process.argv ?? []) {
    if (typeof arg !== 'string' || arg === argv1 || arg.startsWith('-')) continue
    if (!/\.asar($|\/)|\.(mjs|cjs|js)$/.test(arg)) continue
    scanned++
    const hit = anchorVersion(arg, 'argv-scan', trace)
    if (hit) return hit
  }
  if (scanned === 0) trace.push({ probe: 'argv-scan', hit: null, note: '无可锚定的 argv 项' })
  // ③ app.asar 裸读锚定（桌面应用的确定性读法，见 asarReadJson 说明）
  if (process.versions?.electron) {
    const execDir = path.dirname(process.execPath)
    const asarPaths = [
      path.resolve(execDir, '..', 'Resources', 'app.asar'),
      path.resolve(execDir, 'resources', 'app.asar'),
    ]
    let sawAsar = false
    for (const asarPath of asarPaths) {
      if (!existsSync(asarPath)) continue
      sawAsar = true
      for (const inner of ['dsh/package.json', 'package.json']) {
        const pkg = asarReadJson(asarPath, inner)
        // 桌面壳内置 dsh 的包名是 @deepseek-ai/dsh-desktop-runtime（实测），CLI
        // 源码包叫 @deepseek-ai/dsh——两者都算命中。
        const okName = pkg?.name === '@deepseek-ai/dsh' || pkg?.name === '@deepseek-ai/dsh-desktop-runtime'
        if (okName && typeof pkg.version === 'string' && pkg.version !== '') {
          trace.push({ probe: 'asar', hit: pkg.version, via: `${asarPath}!${inner}` })
          return pkg.version
        }
      }
    }
    trace.push({ probe: 'asar', hit: null, note: sawAsar ? 'asar 存在但未读到 @deepseek-ai/dsh' : 'asar 路径不存在' })
  } else {
    trace.push({ probe: 'asar', hit: null, note: '非 Electron 进程' })
  }
  // ③′ 桌面运行时 payload 版本：primary-runtime/runtime.json 的 desktopVersion
  //     （真实文件系统，任何上下文可读；比 asar 略弱——payload 可能落后应用壳）
  {
    const execDir = path.dirname(process.execPath)
    const runtimeJsons = (process.argv ?? [])
      .filter((a) => typeof a === 'string' && a !== '' && !a.startsWith('-'))
      .map((a) => path.join(a, 'runtime.json'))
    runtimeJsons.push(path.resolve(execDir, '..', 'Resources', 'runtime', 'primary-runtime', 'runtime.json'))
    for (const rj of runtimeJsons) {
      try {
        if (!existsSync(rj)) continue
        const meta = JSON.parse(readFileSync(rj, 'utf8'))
        const v = meta?.desktopVersion
        if (typeof v === 'string' && v !== '') {
          trace.push({ probe: 'desktop-runtime', hit: v, via: rj })
          return v
        }
      } catch { /* 单个坏文件换下一个 */ }
    }
    trace.push({ probe: 'desktop-runtime', hit: null })
  }
  // ④ Electron app.getVersion()。纯 Node 下 require('electron') 得到路径字符串
  //    或直接找不到，类型守卫天然挡掉。
  try {
    const electron = createRequire(import.meta.url)('electron')
    if (electron && typeof electron === 'object' && typeof electron.app?.getVersion === 'function') {
      const v = electron.app.getVersion()
      const hit = typeof v === 'string' && v !== '' ? v : null
      trace.push({ probe: 'electron-api', hit })
      if (hit) return hit
    } else {
      trace.push({ probe: 'electron-api', hit: null, note: 'require 结果非 API 对象' })
    }
  } catch {
    trace.push({ probe: 'electron-api', hit: null, note: 'require 失败' })
  }
  // ⑤ home 全局兜底
  try {
    const req = createRequire(path.join(dshHome, 'node_modules', 'package.json'))
    const pkg = req('@deepseek-ai/dsh/package.json')
    const hit = typeof pkg?.version === 'string' && pkg.version !== '' ? pkg.version : null
    trace.push({ probe: 'home-global', hit, note: hit ? '兜底命中——home 全局版本可能陈旧' : null })
    return hit
  } catch {
    trace.push({ probe: 'home-global', hit: null })
    return null
  }
}

export function readHostVersion(dshHome) {
  return collectHostVersion(dshHome, [])
}

/** host-debug 路由用：版本 + 每级探针轨迹 */
export function readHostVersionDebug(dshHome) {
  const trace = []
  return { version: collectHostVersion(dshHome, trace), trace }
}

// ── 预设源解析 ──────────────────────────────────────────────────────────────

/**
 * 解析 preset.yml 的显示元数据（name / description / order）。description 在
 * 源文件里是折叠多行纯量，yaml.parse 自动拼成单值。字段缺失返回 null——
 * 它们在声明行 config 里都是宿主可选键。
 */
export function parsePresetMeta(yaml, presetYmlText) {
  const data = yaml.parse(presetYmlText)
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('preset.yml 顶层不是键值映射')
  }
  return {
    name: typeof data.name === 'string' && data.name !== '' ? data.name : null,
    description: typeof data.description === 'string' && data.description !== '' ? data.description : null,
    order: Number.isInteger(data.order) ? data.order : null,
  }
}

/**
 * 解析 agent.cordis.yml 为完整 plugins 数组。`!!js` 先中和（见
 * preprocessPatchText）；顶层必须是数组。
 */
export function parseAgentPlugins(yaml, agentYmlText) {
  const data = yaml.parse(preprocessPatchText(agentYmlText))
  if (!Array.isArray(data)) throw new Error('agent.cordis.yml 顶层不是数组')
  return data
}

/**
 * 组装声明行（insert 列表元素）：id 固定 preset-maoying，config 内联 preset
 * 元数据与 plugins 全量数组。name/description/order 缺省时不写（宿主可选键）。
 */
export function buildPresetRow({ meta, plugins }) {
  const config = { id: PRESET_ID }
  if (meta.name !== null) config.name = meta.name
  if (meta.description !== null) config.description = meta.description
  if (meta.order !== null) config.order = meta.order
  config.plugins = plugins
  return {
    insert: [
      {
        id: `preset-${PRESET_ID}`,
        name: PRESET_ROW_NAME,
        config,
      },
    ],
  }
}

/**
 * 解析 agent.cordis.v2.yml（v2 组合源，patch 形态）为声明行数组。`!!js` 先
 * 中和（见 preprocessPatchText）；顶层必须是单元素数组、唯一元素带非空 insert
 * 数组（6 条 preset 声明行），不合形即抛——坏了宁可 fail-open 也不写半截块。
 */
export function parsePresetRows(yaml, agentCordisV2Text) {
  const data = yaml.parse(preprocessPatchText(agentCordisV2Text))
  if (!Array.isArray(data) || data.length !== 1 || data[0] === null || typeof data[0] !== 'object' || Array.isArray(data[0])) {
    throw new Error('agent.cordis.v2.yml 顶层必须是单元素数组，唯一元素为带 insert 键的映射')
  }
  const rows = data[0].insert
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('agent.cordis.v2.yml 缺少非空 insert 数组')
  for (const row of rows) {
    if (row === null || typeof row !== 'object' || Array.isArray(row) || typeof row.id !== 'string' || typeof row.name !== 'string') {
      throw new Error('agent.cordis.v2.yml 的 insert 数组里存在不合形的声明行（缺 id/name）')
    }
  }
  return rows
}

/**
 * 按宿主版本组装托管块声明行数组（双形态的唯一决策点）：
 *   - 宿主 ≥ 0.2.1-rc.2（hostRejectsInlineDelegation）→ 'v2'：解析
 *     agent.cordis.v2.yml，返回 6 条声明行（主编 preset + 5 张角色 preset，
 *     委派行 agentPreset 形状）。其中宿主 ≥ 0.2.2-alpha.2
 *    （hostMergedSubagentListAgents）时再剥离主编 preset 的
 *     tool-subagent-list-agents 行——0.2.2 把 list_agents 并进了
 *     dsh-tool-subagent-control 主导出，旧行会因模块不存在整张 preset 被
 *     注册表判 broken（issue #7）；
 *   - 宿主 < 0.2.1-rc.2（确知旧版）→ 'v1'：现有单行组装路径原样（内联
 *     persona/toolFilter 形状）；
 *   - 版本完全未知（五级探针全败）→ 不组装：rows 返回 null、reason
 *     'version-unknown'。真实宿主若 ≥ 0.2.1-rc.2，dsh-tool-subagent 会拒绝
 *     v1 内联形状（五路委派全废、只能等探测成功才自愈），「不声明」比
 *     「声明成 v1」安全；shape 仍保守记 'v1'（仅名义标签，本次不落盘）。
 * yaml 包不可用或组合源解析失败时同样 rows 返回 null（shape/hostVersion 照常
 * 带回，reason 区分 'yaml-unavailable' / 'compose-failed' / 'version-unknown'），
 * 由调用方走既有的「只落文件、跳过声明行并 warn、下次自愈」分支。
 * 返回对象另带 presetName：包内 preset.yml 顶层 name:（预设显示名，坏块检测
 * 用，见 upsertManagedBlock）；读不到为 null，绝不因它拖累组合主流程。
 */
/**
 * 读预设显示名（包内 preset.yml 顶层 name:），供坏块检测匹配「- id: <显示名>」
 * 坏块形状（issue #1：Android compat 壳把 preset 元数据拍平成这种坏行）。
 * 任何失败（文件缺失 / 解析炸）返回 null——它只是可选输入，读不到就跳过检测。
 */
function readPresetName(yaml) {
  try {
    return parsePresetMeta(yaml, readFileSync(path.join(PLUGIN_ROOT, 'presets', PRESET_ID, 'preset.yml'), 'utf8')).name
  } catch {
    return null
  }
}
/**
 * preset 声明行里的本地插件名换成 file:// 绝对地址。相对名按「声明方 baseUrl」
 * 解析——home 托管块的声明基座在宿主 asar 内部，'./x.mjs' 在桌面应用里永远
 * 落空（注册表审计报 never started，0.1.8 host-debug 实测坐实）。Node ESM 对
 * file:// URL 是合法模块说明符，指向 <home>/.agent-presets/maoying/ 安装副本
 * （真实文件系统，任何进程可读）。
 *
 * 遍历策略：保守递归下钻声明行整棵结构（对象/数组逐层走），不只盯
 * config.plugins 一层——v1 组合源的 cordis:group 子件就挂在 config 数组里，
 * 未来再嵌套一层的 './' 本地名只盯单层会静默漏改。凡遍历到的 './' 开头字符串
 * 一律视为插件名候选替换：声明行里其余字符串都是 persona/提示词类文案，约定
 * 不会以 './' 开头，误替换面为零。
 */
function absolutizeLocalPluginNames(rows, presetDir) {
  const walk = (node) => {
    if (typeof node === 'string') {
      return node.startsWith('./') ? pathToFileURL(path.join(presetDir, node.slice(2))).href : node
    }
    if (Array.isArray(node)) return node.map(walk)
    if (node !== null && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, walk(v)]))
    }
    return node
  }
  return walk(rows)
}

/**
 * 从解析后的 v2 声明行里剥离 tool-subagent-list-agents 行（issue #7）：
 * 0.2.2-alpha.2 起该子路径导出已删除，行保留会让模块解析失败 → 行 never
 * started → 注册表审计把整张主编 preset 判 broken、从选择器消失。list_agents
 * 工具本身由 control 主导出的 apply 末尾自动注册，剥离后能力无损。
 *
 * 匹配按插件名（name === '@deepseek-ai/dsh-tool-subagent-control/list-agents'）
 * 而非行 id——id 是书写约定，name 才是宿主解析模块的键。保守递归下钻整棵
 * 结构（对象/数组逐层走），任何深度的行都剥；原地修改并回传同一数组。
 * @param {Array<object>} rows - parsePresetRows 产物（insert 列表元素数组）
 * @returns {Array<object>} 同一 rows（已剥离）
 */
function stripMergedSubagentListAgents(rows) {
  const walk = (node) => {
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) {
        const item = node[i]
        if (item !== null && typeof item === 'object' && !Array.isArray(item) && item.name === SUBAGENT_LIST_AGENTS_ROW_NAME) {
          node.splice(i, 1)
          continue
        }
        walk(item)
      }
      return
    }
    if (node !== null && typeof node === 'object') {
      for (const v of Object.values(node)) walk(v)
    }
  }
  walk(rows)
  return rows
}

/**
 * 给 v2 的 6 张 preset 各注入一行原生工具根白名单（宿主 ≥ 0.3.0-rc.3）：
 *
 * 宿主系统提示的 tools 由 tool provider 直接收集（自 0.2.2 起
 * `system-prompt/assemble` 的 waterfall 只处理 sections/contexts/variables，
 * 返回对象里的 tools 会被宿主本地 tools 覆盖）；`tools.restrict({ allow })`
 * 又只约束 inherited 工具、对注册在 Agent 自身 scope 的工具（dsh-cua 给非 ptc
 * Agent 注册的 `cua_run_code`、plan-mode 的 `exit_plan_mode` 等）无效。唯一
 * 同时覆盖 inherited 与 own 的宿主机制是原生根 registry 的 `allow` 配置：
 * 根的白名单同时过滤 `getAll`（模型可见/step 声明）与 `get`（执行），且可在
 * preset 作用域挂自己的根（agent 用最近根，覆盖宿主根）。
 *
 * 白名单来源与 restrict.mjs 同源：角色 preset 取自身 `maoying-restrict`
 * 行的 `config.allow`；主编 preset 取 restrict.mjs 导出的 MAIN_AGENT_ALLOW
 * （含 bash + pwsh——tool-pwsh 在 Windows 注册的是 `pwsh` 工具名）。
 * 注入的根行加在每张 preset 的 plugins 列表最前；已存在同名行则跳过（幂等）。
 * @param {Array<object>} rows - parsePresetRows 产物（6 条 AgentPreset 声明行）
 * @returns {Array<object>} 同一 rows（已注入）
 */
function injectNativeToolRoots(rows) {
  const walk = (node) => {
    if (Array.isArray(node)) {
      for (const item of node) {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
        if (item.name === AGENT_PRESET_ROW_NAME && Array.isArray(item.config?.plugins)) {
          const plugins = item.config.plugins
          if (plugins.some((row) => row?.name === NATIVE_TOOL_ROOT_ROW_NAME)) continue
          const restrictRow = plugins.find((row) => row?.name === './restrict.mjs' || (typeof row?.name === 'string' && row.name.endsWith('/restrict.mjs')))
          const configured = restrictRow?.config?.allow
          const allow = Array.isArray(configured) && configured.length > 0 ? [...configured] : [...MAIN_AGENT_ALLOW]
          plugins.unshift({
            id: 'tool-registry-native',
            name: NATIVE_TOOL_ROOT_ROW_NAME,
            config: { allow },
          })
        }
        walk(item.config?.plugins)
      }
      return
    }
    if (node !== null && typeof node === 'object') {
      for (const v of Object.values(node)) walk(v)
    }
  }
  walk(rows)
  return rows
}

export function composeManagedRows(home, logger = console) {
  const hostVersion = readHostVersion(home)
  const useV2 = hostVersion !== null && hostRejectsInlineDelegation(hostVersion)
  const shape = useV2 ? 'v2' : 'v1'
  // 版本完全未知（五级探针全败）时保持「不声明」而不是「声明成 v1 内联」：
  // 若真实宿主 ≥ 0.2.1-rc.2，v1 内联声明行会被 dsh-tool-subagent 整批拒绝，
  // 五路委派全废且探测成功前无法自愈。走既有的 partial 分支（预设文件照落、
  // warn 留痕、下次宿主启动自动补写），与 yaml-unavailable 同一自愈语义。
  // 确知宿主 < 0.2.1-rc.2 时 v1 内联仍照写（下方原路径不变）。
  if (hostVersion === null) {
    return { shape, rows: null, hostVersion, yaml: null, reason: 'version-unknown', presetName: null }
  }
  const yaml = loadYamlLib(home)
  if (!yaml) return { shape, rows: null, hostVersion, yaml: null, reason: 'yaml-unavailable', presetName: null }
  try {
    const installedDir = path.join(home, '.agent-presets', PRESET_ID)
    if (useV2) {
      const text = readFileSync(path.join(PLUGIN_ROOT, 'presets', PRESET_ID, AGENT_CORDIS_V2_FILE), 'utf8')
      let rows = parsePresetRows(yaml, text)
      // ≥ 0.2.2-alpha.2：list-agents 子路径导出已并入 control 主导出（issue #7），
      // 剥离前再 absolutize——剥离只删行，不影响 './' 名的替换。
      if (hostMergedSubagentListAgents(hostVersion)) rows = stripMergedSubagentListAgents(rows)
      // ≥ 0.3.0-rc.3：原生工具根支持 allow 白名单——给 6 张 preset 各注入根行，
      // 真正按名收窄模型可见/可执行工具面（覆盖 inherited 与 Agent own 工具）。
      if (hostSupportsNativeToolAllow(hostVersion)) rows = injectNativeToolRoots(rows)
      return {
        shape,
        rows: absolutizeLocalPluginNames(rows, installedDir),
        hostVersion,
        yaml,
        reason: null,
        presetName: readPresetName(yaml),
      }
    }
    const sourceDir = path.join(PLUGIN_ROOT, 'presets', PRESET_ID)
    const meta = parsePresetMeta(yaml, readFileSync(path.join(sourceDir, 'preset.yml'), 'utf8'))
    const plugins = parseAgentPlugins(yaml, readFileSync(path.join(sourceDir, 'agent.cordis.yml'), 'utf8'))
    // rows 统一为 insert 列表（stringifyManagedBlock 据此渲染同一 - insert: 结构；
    // 与 v1 历史产物逐字节同形，老 home 升级零抖动）
    return {
      shape,
      rows: absolutizeLocalPluginNames(buildPresetRow({ meta, plugins }).insert, installedDir),
      hostVersion,
      yaml,
      reason: null,
      presetName: meta.name,
    }
  } catch (err) {
    logger.warn?.(`maoying-installer: 组合源解析失败（${shape} 形态，已跳过声明行）: ${err?.message ?? err}`)
    return { shape, rows: null, hostVersion, yaml, reason: 'compose-failed', presetName: null }
  }
}

/**
 * 序列化声明行为托管块正文（不含起止标记）。参数 rows 是 insert 列表
 * （v1 一行 / v2 六行），统一渲染为同一 `- insert:` 列表结构；yaml 可用走
 * YAML 块形态，yaml 不可用回退为整段 JSON 单行（YAML 1.2 是 JSON 超集，
 * 宿主解析无感）。
 */
export function stringifyManagedBlock(yaml, rows) {
  const doc = [{ insert: Array.isArray(rows) ? rows : [rows] }]
  if (yaml) {
    // lineWidth: 0 关掉自动折行——plain 标量折行虽合法但产物不可读、diff 噪音大
    return `${MANAGED_BEGIN}\n${yaml.stringify(doc, { lineWidth: 0 }).replace(/\n+$/, '')}\n${MANAGED_END}`
  }
  // JSON 回退分支生产不可达（宿主 <home>/node_modules 必带 yaml 包，loadYamlLib
  // 读不到时 composeManagedRows 已提前返回 null rows）——仅测试直传 yaml=null
  // 可达（test/installer-shape.test.mjs 验证 JSON 形态同为合法 YAML）。
  return `${MANAGED_BEGIN}\n${JSON.stringify(doc)}\n${MANAGED_END}`
}

// ── patch 托管块手术：写入层选择 + 块 upsert + 块删除 ────────────────────────

/**
 * 托管块写入层的环境变量覆盖名：插件包名 dsh-maoying 转大写、`-` 换 `_`，再加
 * 后缀 `_PATCH_LAYER`。从包名现算而非手写死串，杜绝拼写漂移。合法值
 * 'home' | 'profile'，非法值 warn 后按启发式走（见 resolvePatchLayer）。
 */
export const PATCH_LAYER_ENV = `${'dsh-maoying'.toUpperCase().replaceAll('-', '_')}_PATCH_LAYER`

/**
 * 选托管块写入层：返回 'home'（<home>/cordis.patch.yml）或 'profile'
 * （<home>/profiles/<name>/cordis.patch.yml）。
 *
 * 环境变量覆盖优先：PATCH_LAYER_ENV 合法值 'home'/'profile'（大小写与首尾
 * 空白宽容）直接生效；非法值 warn 一次、按启发式走（显式点名写错了不该静默
 * 吞掉，也不该炸主流程）。
 *
 * 启发式（Android compat 壳检测，issue #1）：壳每次启动都会把 home 层 patch
 * 重写坏——把 preset 的 name/description 拍平成缩进错误的声明行（形如
 * `- id: 毛颖创作 (Maoying)` 后跟 8 空格缩进的 name:），宿主
 * loadOptionalPatches 解析 fatal。命中 platform === 'android'、home 路径含
 * `com.deepseek.harness.compat`、或含 `/payload/` 路径段任一条件即判为该壳
 * 环境 → 'profile'（壳不碰 profile 层的托管块，宿主对两层 patch 都挂 HMR，
 * profile 层是合法写入目标）；其余环境 → 'home'。home/env/platform 均可
 * 注入（纯函数，测试缝）。
 */
export function resolvePatchLayer(home, env = process.env, { platform = process.platform, logger = console } = {}) {
  const heuristic =
    platform === 'android' ||
    String(home).includes('com.deepseek.harness.compat') ||
    String(home).split(/[\\/]+/).includes('payload')
      ? 'profile'
      : 'home'
  const raw = typeof env?.[PATCH_LAYER_ENV] === 'string' ? env[PATCH_LAYER_ENV].trim().toLowerCase() : ''
  if (raw === 'home' || raw === 'profile') return raw
  if (raw !== '') {
    logger.warn?.(
      `maoying-installer: 环境变量 ${PATCH_LAYER_ENV}=${env[PATCH_LAYER_ENV]} 非法（合法值 home/profile），按环境启发式处理 → ${heuristic} 层`,
    )
  }
  return heuristic
}

/**
 * 解析 profile 层 patch 文件路径：从 argv 找 `--profile <name>`（兼容
 * `--profile=<name>`，首个命中为准；参数在但值缺失视同没传），没有该参数兜底
 * 'web'。目标目录 <home>/profiles/<name>/ 存在才返回绝对路径——该层由宿主建
 * 好后插件才写，绝不越权替宿主 mkdir 整条 profiles 链；不存在返回 null，由
 * 调用方退回 home 层并 warn。argv 可注入（纯函数，测试缝）。
 */
export function resolveProfilePatchPath(home, argv = process.argv) {
  let name = null
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--profile') {
      const next = argv[i + 1]
      name = typeof next === 'string' && next !== '' ? next : null
      break
    }
    if (typeof arg === 'string' && arg.startsWith('--profile=')) {
      name = arg.slice('--profile='.length)
      break
    }
  }
  if (name === null || name === '') name = 'web'
  const dir = path.join(home, 'profiles', name)
  return existsSync(dir) ? path.join(dir, 'cordis.patch.yml') : null
}

/**
 * 在行数组里定位托管块 [begin, end]（闭区间下标）。无起始标记返回 null；
 * 有起始无结束（托管块损坏，多半是手工删了半截）throw——拒绝写盘，绝不覆盖
 * 手工内容。只认首对：首对之后若再出现起始标记（用户误复制了一份托管块），
 * warn 提醒手工清理，多余的块按普通用户内容原样保留、绝不动它。
 */
export function findManagedSpan(lines, { logger = console } = {}) {
  const begin = lines.findIndex((l) => l.trim() === MANAGED_BEGIN)
  if (begin === -1) return null
  for (let i = begin + 1; i < lines.length; i++) {
    if (lines[i].trim() === MANAGED_END) {
      if (lines.slice(i + 1).some((l) => l.trim() === MANAGED_BEGIN)) {
        logger.warn?.(
          'maoying-installer: cordis.patch.yml 里检测到第二处 dsh-maoying 托管块起始标记——' +
            '疑似误复制；本安装器只维护第一对，多余的块请手工删除',
        )
      }
      return { begin, end: i }
    }
  }
  throw new Error(
    `cordis.patch.yml 的 dsh-maoying 托管块已损坏（只有起始标记、找不到结束标记 "${MANAGED_END}"）：` +
      '请手工补回结束标记，或把整个托管块删除后重试；已拒绝写盘以免覆盖手工内容',
  )
}

/**
 * 把托管块文本 upsert 进指定 patch 文件。目标文件：opts.patchPath（profile
 * 层等自定义目标）优先，未传维持 home 层 <home>/cordis.patch.yml 默认。返回
 * 动作：
 *   'skipped'  — 托管块已在且内容与版本标记都一致，零写盘；
 *   'updated'  — 整块替换（块外用户内容一字节不动）；
 *   'created'  — 原无托管块，文末追加（home 层默认路径的文件不存在则连头注释
 *                一起新建；自定义 patchPath 的新文件不写头注释）；
 *   'rejected' — 写前 YAML 自检未过：整笔不写盘，warn 带文件路径与解析错误
 *                （块外多半有宿主都解不了的结构性坏行，交手工清理）。
 *
 * opts.yaml（可选）：传入时把拼装完的最终文件内容整体 yaml.parse 回验一遍
 *（!!js 表达式先经 preprocessPatchText 中和——宿主解析前做同样预处理，别把
 * 手工 `!!js` 条目误判成坏内容）。issue #1 场景里壳写坏的行混在托管块之外，
 * 盲写救不了宿主 fatal，自检失败就整笔不写、留 warn 自愈线索。未传（旧调用
 * 方/直测）维持原行为、不自检。
 *
 * opts.presetName（可选，预设显示名）：坏块检测——托管块之外若有行长成
 * `- id: <presetName>`（显示名被当 id，正是壳拍平 preset.yml 的坏块形状），
 * warn 提示手工清理；只警告不删——那是块外「用户内容」，安装器绝不动它。
 *
 * 并发与原子性考量（不变，宿主级共享文件，CLI 与桌面可能双开）：写盘走「同
 * 目录临时文件 + renameSync 原子替换」（临时件随 patchPath 落其所在目录，带
 * pid 命名，多进程各写各的互不踩踏），不做整文件截断覆写——rename 在同一文
 * 件系统内要么整体成功要么不动，任何时刻盘上只有完整的旧内容或完整的新内容，
 * 进程中途崩溃也绝不会留下半截 YAML。跨进程仍是「各自基于快照整文件替换」
 * 的后写者赢语义（零依赖设计不引文件锁）；配合写前重读对比，把「内容并无
 * 变化」的二跑收敛为零写盘，交错写的实际危害只剩同刻并发更新的丢失，不会
 * 产生损坏文件。
 */
export function upsertManagedBlock(dshHome, blockText, { versionMarkerCurrent, logger = console, patchPath, yaml, presetName } = {}) {
  const custom = typeof patchPath === 'string' && patchPath !== ''
  const target = custom ? patchPath : path.join(dshHome, 'cordis.patch.yml')
  const targetDir = path.dirname(target)
  let text = null
  try {
    text = readFileSync(target, 'utf8')
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err
  }
  const eol = text !== null && text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text !== null ? text.split(/\r?\n/) : custom ? [] : [HOME_PATCH_HEADER, '']
  const incoming = blockText.replace(/\r?\n/g, '\n')

  const span = findManagedSpan(lines, { logger }) // 损坏块 throw，直接中止（未写任何盘）
  if (span !== null) {
    const existing = lines.slice(span.begin, span.end + 1).join('\n')
    if (versionMarkerCurrent && existing === incoming) return 'skipped'
    lines.splice(span.begin, span.end - span.begin + 1, ...incoming.split('\n'))
  } else {
    // 文末追加。非空文件先补尾换行（若缺）——split 出的末尾 '' 元素正好兼任
    // 块前空行分隔；刚补的 '' 同理。空文件（text === null）时 home 层默认路径
    // 前面已有头注释，自定义路径直接以托管块开头。
    if (text !== null && text.trim() !== '' && lines[lines.length - 1].trim() !== '') lines.push('')
    lines.push(...incoming.split('\n'), '')
  }
  // 坏块检测（只 warn 不动）：托管块之外若有人把预设显示名写成了 id（壳拍平
  // preset.yml 的典型坏块形状，issue #1），提示手工清理——这些行宿主解不了，
  // 但它们是块外「用户内容」，安装器绝不替用户删。
  if (typeof presetName === 'string' && presetName !== '') {
    const escaped = presetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const badLine = new RegExp(`^\\s*-\\s*id:\\s*${escaped}\\s*(#.*)?$`)
    const outside = span !== null ? [...lines.slice(0, span.begin), ...lines.slice(span.end + 1)] : lines
    const badCount = outside.filter((line) => badLine.test(line)).length
    if (badCount > 0) {
      logger.warn?.(
        `maoying-installer: ${target} 托管块之外检测到 ${badCount} 处「- id: ${presetName}」形状的坏行` +
          '（预设显示名被当作 id，常见于 Android compat 壳重写 home patch 时拍平 preset 元数据）——' +
          '这些行宿主无法解析，请手工删除（安装器不替你动块外内容）',
      )
    }
  }
  const content = lines.join(eol)
  // 写前 YAML 自检（传了 yaml 才做）：最终文件整体回验，坏内容一笔不写。
  try {
    if (yaml) yaml.parse(preprocessPatchText(content))
  } catch (err) {
    logger.warn?.(
      `maoying-installer: ${target} 拼装结果未过 YAML 自检，已拒绝写盘` +
        `（托管块之外多半有宿主也解不了的结构性坏行，请手工清理后重启自愈；本块内容已在上方逐字保留）: ${err?.message ?? err}`,
    )
    return 'rejected'
  }
  // 写前重读对比（幂等强化）：首次读到真正写盘之间文件可能已被并发进程改成
  // 与目标一致的内容——已一致就不再写盘，省一次 mtime 抖动、也收窄交错写窗口。
  try {
    if (readFileSync(target, 'utf8') === content) return 'skipped'
  } catch { /* 重读失败（文件被并发删/权限抖动）按首次写处理 */ }
  // 原子落盘：临时文件带 pid 命名，多进程各写各的临时件互不踩踏。
  mkdirSync(targetDir, { recursive: true })
  const tmpPath = path.join(targetDir, `.cordis.patch.yml.tmp-${process.pid}`)
  writeFileSync(tmpPath, content, 'utf8')
  try {
    renameSync(tmpPath, target)
  } catch (err) {
    // rename 失败（极端：目标被锁/跨设备等）清掉自己的临时件后原样抛出，
    // 由调用方 warn 兜底——绝不让安装器炸宿主。
    try { unlinkSync(tmpPath) } catch { /* 临时件清理失败无所谓，pid 命名不互踩 */ }
    throw err
  }
  return span !== null ? 'updated' : 'created'
}

/**
 * 删除 home 层 <home>/cordis.patch.yml 里的本插件托管块（含起止标记），块外
 * 用户内容一字节不动；写回沿用「同目录临时件 + renameSync 原子替换」纪律
 *（临时件带 pid 命名，与 upsertManagedBlock 同款）。返回动作：
 *   'removed' — 找到并已整段删除；
 *   'absent'  — 文件不存在 / 无托管块 / 文件读不了（warn 留痕后按无需清理
 *               处理）——都是 no-op；
 *   'damaged' — 托管块损坏（只有起始标记、找不到结束标记）：warn、原文件
 *               一字节不动、不炸主流程（升级清理是尽力而为，坏块留给人工，
 *               或交给既有写路径的损坏即中止语义）。
 * 用途：写入层切到 profile 层时清掉 home 层遗留托管块，防 home+profile 双
 * 声明（issue #1 的升级路径）。rename 失败原样抛出，由调用方兜 try/catch。
 */
export function removeManagedBlockFromHome(home, { logger = console } = {}) {
  const patchPath = path.join(home, 'cordis.patch.yml')
  let text = null
  try {
    text = readFileSync(patchPath, 'utf8')
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      logger.warn?.(`maoying-installer: 读取 ${patchPath} 失败，跳过 home 层托管块清理: ${err?.message ?? err}`)
    }
    return 'absent'
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  let span = null
  try {
    span = findManagedSpan(lines, { logger })
  } catch (err) {
    logger.warn?.(`maoying-installer: home 层托管块损坏，跳过清理（文件保持原样）: ${err?.message ?? err}`)
    return 'damaged'
  }
  if (span === null) return 'absent'
  lines.splice(span.begin, span.end - span.begin + 1)
  const content = lines.join(eol)
  const tmpPath = path.join(path.dirname(patchPath), `.cordis.patch.yml.tmp-${process.pid}`)
  writeFileSync(tmpPath, content, 'utf8')
  try {
    renameSync(tmpPath, patchPath)
  } catch (err) {
    // rename 失败清掉自己的临时件后原样抛出——调用方（ensurePresetInstalled
    // 第 4 步）兜 try/catch，绝不让清理动作炸宿主启动。
    try { unlinkSync(tmpPath) } catch { /* 临时件清理失败无所谓，pid 命名不互踩 */ }
    throw err
  }
  return 'removed'
}

/**
 * 清扫托管块临时件残留：upsertManagedBlock / removeManagedBlockFromHome 在
 * writeFileSync 与 renameSync 之间崩溃（kill -9 / 断电）时，
 * `.cordis.patch.yml.tmp-<pid>` 会永远留在目标目录。仅在插件启动（apply 早期）
 * 顺带跑一次，纪律：
 *   - 只认本插件的临时件命名（`.cordis.patch.yml.tmp-` 前缀 + 纯数字 pid 后缀，
 *     与 upsertManagedBlock 的命名一字不差），其余文件一概不碰；
 *   - mtime 超过 1 小时才删——正常写盘从建临时件到 rename 是毫秒级，1h 窗口
 *     绝不误杀并发进程正在写的临时件；
 *   - 只扫 home 根：profile 层等自定义 patchPath 的临时件落各自目录（宿主管
 *     理的目录不顺手扩面），崩溃残留概率极低且是纯注释性垃圾文件，无害；
 *   - 全程自吞错（目录读不到 / 单个 stat/unlink 失败都跳过）：清扫是顺手卫生，
 *     绝不能影响宿主启动，也不为它打日志刷屏。
 * @returns {number} 本次删除的残留临时件个数（测试与观察用）
 */
export function sweepStaleManagedBlockTmp(dshHome, { now = Date.now(), maxAgeMs = 3_600_000 } = {}) {
  let names
  try {
    names = readdirSync(dshHome)
  } catch {
    return 0 // home 不存在/读不到：无事可扫
  }
  let removed = 0
  for (const name of names) {
    if (!/^\.cordis\.patch\.yml\.tmp-\d+$/.test(name)) continue
    try {
      if (now - statSync(path.join(dshHome, name)).mtimeMs <= maxAgeMs) continue
      unlinkSync(path.join(dshHome, name))
      removed += 1
    } catch {
      /* 单个探测/删除失败跳过——下个启动周期再试 */
    }
  }
  return removed
}

// ── 方法论技能落盘 ──────────────────────────────────────────────────────────

/** 技能源目录（包内 skills/）。 */
const SKILLS_SOURCE_DIR = path.join(PLUGIN_ROOT, 'skills')

/** 只搬 maoying-* 前缀的技能目录——<home>/skills 里用户自己的技能绝不触碰。 */
const SKILL_DIR_PREFIX = 'maoying-'

/**
 * 递归收集目录下全部文件的相对路径（POSIX 分隔）。目录打不开/不存在返回
 * null——与「空目录返回 []」严格区分：源目录读失败时调用方必须跳过版本标记
 * （否则标记谎报，下次启动误判无需重装）；子目录读失败整棵按失败算。
 * @returns {string[]|null} 相对路径列表；读取失败返回 null
 */
function listSkillFiles(dir, relBase = '') {
  const files = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return null
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = relBase === '' ? entry.name : `${relBase}/${entry.name}`
    if (entry.isDirectory()) {
      const sub = listSkillFiles(path.join(dir, entry.name), rel)
      if (sub === null) return null
      files.push(...sub)
    } else if (entry.isFile()) files.push(rel)
  }
  return files
}

/**
 * 把包内 skills/ 的 maoying-* 技能目录复制到 <home>/skills/<name>/：
 *   - 文件逐字节比较（Buffer.equals），内容一致不写（保住 mtime，二跑零写盘）；
 *   - 每个技能目录落 .installed-version 标记（语义同预设标记：一致不重写）；
 *   - <home>/skills 不存在则递归创建；非 maoying-* 前缀的目录一概不看。
 * 返回本次有复制动作的技能目录名列表。单个技能失败只 warn 不拖累其余。
 */
export function installSkills(dshHome, { version, logger = console } = {}) {
  const copied = []
  let entries
  try {
    entries = readdirSync(SKILLS_SOURCE_DIR, { withFileTypes: true })
  } catch (err) {
    logger.warn?.(`maoying-installer: 读取包内技能目录 ${SKILLS_SOURCE_DIR} 失败（已跳过技能落盘）: ${err?.message ?? err}`)
    return copied
  }
  const skillsHome = path.join(dshHome, 'skills')
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || !entry.name.startsWith(SKILL_DIR_PREFIX)) continue
    const srcDir = path.join(SKILLS_SOURCE_DIR, entry.name)
    const dstDir = path.join(skillsHome, entry.name)
    let touched = false
    try {
      const files = listSkillFiles(srcDir)
      if (files === null) {
        // 源目录读失败：这次连「已装」的版本标记都不能写——标记谎报会让下次
        // 启动误判无需重装。throw 进下面的 per-skill catch，warn 留痕待自愈。
        throw new Error('包内技能源目录不可读')
      }
      for (const rel of files) {
        if (syncFileIfChanged(path.join(srcDir, rel), path.join(dstDir, rel))) touched = true
      }
      try {
        writeMarkerIfChanged(dstDir, version)
      } catch (err) {
        logger.warn?.(`maoying-installer: 技能 ${entry.name} 的 .installed-version 标记写入失败（不影响技能本体）: ${err?.message ?? err}`)
      }
    } catch (err) {
      logger.warn?.(`maoying-installer: 技能 ${entry.name} 落盘失败（已跳过，不影响其他技能与预设）: ${err?.message ?? err}`)
    }
    if (touched) copied.push(entry.name)
  }
  return copied
}

// ── 创作台面板：/api/maoying/* 路由（三期）─────────────────────────────────
//
// 要点：
//   · 宿主路由自带信任围栏只挂在 /api 网关上；/api/maoying 前缀更长，
//     webserver 最长前缀优先会命中本插件而绕过网关围栏，故在此复刻同一
//     围栏语义（Host 回环或 webRuntime.trustedHosts + 拒 cross-site +
//     origin 同源校验）。
//   · 所有响应 JSON；错误形状统一 { ok: false, error }（读路由按契约可省
//     ok），状态码 403/404/409/413/422/500 语义见 docs/creator-panel.md §2。
//   · 业务读写全部在 lib/panel-core.mjs，这里只做围栏与分发。

function header(headers, name) {
  const value = headers[name]
  return typeof value === 'string' ? value : undefined
}

function parseAuthority(authority) {
  try { return new URL(`http://${authority}`) } catch { return undefined }
}

/** 回环地址判定：localhost、[::1] 与 127.0.0.0/8 全段。 */
function isLoopbackHostname(hostname) {
  if (hostname === 'localhost' || hostname === '[::1]') return true
  const parts = hostname.split('.')
  return parts.length === 4 && parts[0] === '127'
    && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)
}

/** Host 头是否落在部署信任列表（精确 host:port，或裸 hostname 放行全端口）。 */
function isTrustedAuthority(hostUrl, trustedHosts) {
  return (trustedHosts ?? []).some((entry) => {
    const entryUrl = parseAuthority(entry)
    if (entryUrl === undefined) return false
    return entryUrl.port === ''
      ? entryUrl.hostname === hostUrl.hostname
      : entryUrl.host === hostUrl.host
  })
}

/**
 * 信任围栏：Host 必须回环或在部署信任表里（防 DNS-rebinding），再拒绝
 * cross-site 浏览器请求；带了 origin 头的还须与 Host 同源。无认证部署的
 * 唯一一道门，任何一步拿不准都按不受信处理。
 */
function isTrustedApiRequest(req, trustedHosts) {
  const host = header(req.headers, 'host')
  if (host === undefined) return false
  const hostUrl = parseAuthority(host)
  if (hostUrl === undefined) return false
  if (!isLoopbackHostname(hostUrl.hostname) && !isTrustedAuthority(hostUrl, trustedHosts)) return false
  if (header(req.headers, 'sec-fetch-site') === 'cross-site') return false
  const origin = header(req.headers, 'origin')
  if (origin === undefined) return true
  // origin 与 Host 做 scheme+host+port 全串比较（URL.origin 对 URL.origin）：
  // 只比 hostname 会放过「同站不同端口」的页面——sec-fetch-site 对它是
  // same-site 而非 cross-site，http://localhost:9999 打本面板端口必须挡下。
  // 威胁模型边界：这道门防外网页面借浏览器发跨源请求（CSRF/DNS-rebinding），
  // 不防本机其他进程/内核——本机攻击面由「只听回环 + 部署信任表」约束。
  try { return new URL(origin).origin === hostUrl.origin } catch { return false }
}

/** JSON 读体限额：5MB，对面板单章正文/设定批量写入量级余量充足。 */
const BODY_LIMIT_BYTES = 5 * 1024 * 1024

/** 读体 idle 超时：连续 30s 无任何数据到达即放弃（防挂起连接占住 handler）。 */
const BODY_IDLE_MS = 30_000

/**
 * 读 JSON 请求体（限额 5MB + 30s idle 超时）。约定：
 *   - 超限 413 / idle 超时 408：本函数先向 res 回 JSON、再销毁连接（顺序反了
 *     客户端只能收到 ECONNRESET，拿不到明确状态码），并 reject 带 responded
 *     标记的错误——外层 catch 看到 responded 不再重复回包；
 *   - 非法 JSON 400、客户端提前断开（close/aborted/流错误）499/400——错误都
 *     带 statusCode，外层 catch 据此回状态码，绝不落到 500；
 *   - 响应已发出的场景 Promise 已结算，后续 reject 是无害 no-op。
 */
function readBody(req, res) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let done = false

    const rejectWith = (statusCode, message) => {
      if (done) return
      done = true
      clearTimeout(idleTimer)
      const err = new Error(message)
      err.statusCode = statusCode
      reject(err)
    }

    // 先响应后断开（413/408 专用）：响应写完再 destroy，客户端拿得到 JSON。
    const respondThenClose = (statusCode, message) => {
      if (done) return
      done = true
      clearTimeout(idleTimer)
      json(res, statusCode, { ok: false, error: message })
      req.destroy()
      const err = new Error(message)
      err.statusCode = statusCode
      err.responded = true
      reject(err)
    }

    // idle 超时：每收到一段数据重置一次；超时按 408 语义先回包再断开。
    const idleTimer = setTimeout(() => respondThenClose(408, 'request body idle timeout (30s no data)'), BODY_IDLE_MS)

    req.on('data', (c) => {
      idleTimer.refresh?.()
      size += c.length
      if (size > BODY_LIMIT_BYTES) {
        respondThenClose(413, `request body too large (limit ${BODY_LIMIT_BYTES} bytes)`)
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      if (done) return
      clearTimeout(idleTimer)
      try {
        // done 置真必须在解析成功之后：先置真再走 catch，rejectWith 的 done
        // 守卫会把 400 拒绝吞掉——promise 永不结算，handler 挂死（坏 JSON 必挂）。
        const parsed = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
        done = true
        resolve(parsed)
      } catch {
        rejectWith(400, 'invalid JSON body')
      }
    })
    req.on('error', (err) => {
      // 流级错误（连接重置等）：无码按 400 语义兜底，不落 500
      if (done) return
      done = true
      clearTimeout(idleTimer)
      if (!Number.isInteger(err?.statusCode)) err.statusCode = 400
      reject(err)
    })
    req.on('close', () => rejectWith(499, 'request closed before body completed'))
    req.on('aborted', () => rejectWith(499, 'request aborted'))
  })
}

function json(res, status, payload) {
  // 无缩进序列化：状态快照等响应可到百 KB 量级，缩进纯增体积（客户端自行格式化）
  const text = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

// 错误原文（可能带本机绝对路径）只进日志；回给浏览器的 message 先把插件
// 安装根与目录锚点替换成 ~ 再说。
const SANITIZE_HOME_DIR = path.resolve(os.homedir())
const SANITIZE_PLUGIN_ROOT = PLUGIN_ROOT.replace(/[\\/]+$/, '')
// DSH_HOME 可指向家目录外（如 /opt/dsh）——它的绝对路径与家目录同级敏感，
// 同样不出门，进替换表。等于文件系统根时置 null 跳过（split('/') 会毁掉
// 整条文本，宁可不脱敏也不能把响应毁成乱码）。
const SANITIZE_DSH_HOME = (() => {
  const resolved = path.resolve(resolveDshHome())
  return resolved === path.sep ? null : resolved.replace(/[\\/]+$/, '')
})()

function sanitizeMessage(message) {
  let text = String(message ?? '')
  // 先长后短：安装根通常是 home/DSH_HOME 的子路径，先替换更具体的
  text = text.split(SANITIZE_PLUGIN_ROOT).join('~')
  text = text.split(SANITIZE_HOME_DIR).join('~')
  if (SANITIZE_DSH_HOME !== null) text = text.split(SANITIZE_DSH_HOME).join('~')
  return text
}

/**
 * 递归脱敏：结构里所有字符串值过一遍 sanitize（默认模块级 sanitizeMessage，
 * 可传路由层的 sanitizeWithRoots 把已注册工作区根并入替换表）。host-debug
 * 响应用——trace.via / runtime.argv / execPath / cwd 等带本机绝对路径的字段，
 * 与错误 message 同一纪律：诊断信息照给，本机路径不出门。
 */
function sanitizeDeep(value, sanitize = sanitizeMessage) {
  if (typeof value === 'string') return sanitize(value)
  if (Array.isArray(value)) return value.map((v) => sanitizeDeep(v, sanitize))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitizeDeep(v, sanitize)]))
  }
  return value
}

// 宿主热切换竞态兜底：「禁用→启用」等操作会重建插件条目纤维，新 apply 先
// 跑、旧实例的路由注销异步落地，注册瞬间旧路由常仍在表里，webServer.register
// 对同 (kind, path) 抛 duplicate。只对 duplicate prefix route 这一种错误短
// 重试等旧注销落地；其余错误原样抛出，真组合冲突不掩盖。
const DUPLICATE_PREFIX_ROUTE_RE = /^webserver: duplicate prefix route "/

/** 带兜底重试的路由注册：仅对 duplicate prefix route 错误重试，其余立即抛出。 */
export async function registerPrefixRouteWithRetry(webServer, route, { attempts = 8, delayMs = 30 } = {}) {
  let lastError
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      // 必须 await：宿主 register 可能返回 rejected promise（异步校验路径），
      // 不 await 则 rejection 接不住（unhandled rejection），duplicate 短重试
      // 形同虚设；await 对同步抛出的路径行为不变，兼容保留。
      return await webServer.register(route)
    } catch (err) {
      if (!DUPLICATE_PREFIX_ROUTE_RE.test(String(err?.message ?? ''))) throw err
      lastError = err
      if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, delayMs))
    }
  }
  throw lastError
}

/**
 * 注册创作台全部路由（docs/creator-panel.md §2 的 23 条）。返回宿主 disposer
 *（由 apply 挂接 ctx.effect——纤维销毁时注销路由，防 HMR 热重载后残留死
 * handler）；webServer 缺席（非 web 部署）时抛错，由 apply 侧统一降级为 warn。
 */
export async function registerCreatorRoutes(ctx) {
  const webServer = ctx?.webServer
  if (!webServer || typeof webServer.register !== 'function') {
    throw new Error('webServer 服务不可用（非 web 部署），创作台路由无处注册')
  }
  // webRuntime 由宿主 web-runtime 行提供；非 web 部署缺失时退化为仅回环信任。
  // 每请求实时读，trustedHosts 变化无需重启插件；读取自捕——围栏检查不能以
  // unhandled rejection 收场，读不到按空信任表继续。
  const trustedHostsOf = () => {
    try { return ctx.get('webRuntime')?.trustedHosts ?? [] } catch { return [] }
  }
  // 纵深加固（本文件可达处）：模块级 sanitizeMessage 的替换表只认 homedir /
  // 插件根 / DSH_HOME；已注册工作区根是 ctx 级事实（registry 可枚举、运行时
  // 可增删），且 sanitizeMessage 定义在本文件而非不可改的 panel-core.mjs，
  // 故在路由层包一层把注册根并入替换表——工作区根落在家目录外时，host-debug
  // trace 与错误 message 里的绝对路径同样不出门。只包本前缀路由内的使用点；
  // registry 读不到按「无根可换」继续，脱敏层绝不炸请求（围栏内仅回环受信
  // 客户端可见，此层属纵深而非唯一防线）。
  const workspaceRoots = () => {
    try {
      return listWorkspaces(ctx.workspaceRegistry)
        .map((entry) => entry.path)
        .filter((root) => root !== path.sep)
        .sort((a, b) => b.length - a.length) // 先长后短：嵌套根先替换更具体的
    } catch {
      return []
    }
  }
  const sanitizeWithRoots = (message) => {
    let text = sanitizeMessage(message)
    for (const root of workspaceRoots()) text = text.split(root).join('~')
    return text
  }

  return registerPrefixRouteWithRetry(webServer, {
    kind: 'prefix',
    path: '/api/maoying',
    handler: async (req, res) => {
      if (!isTrustedApiRequest(req, trustedHostsOf())) {
        // 错误形状契约（本文件 §路由要点：「错误形状统一 { ok: false, error }」）：
        // 围栏 403 也带 ok:false，客户端形状检查不必对这一条网开一面。
        json(res, 403, { ok: false, error: 'forbidden' })
        return
      }
      try {
        // url/route 解析进 try：畸形 requestTarget 不至于绕过错误通道裸崩
        const url = new URL(req.url, 'http://dsh.internal')
        const route = url.pathname.replace(/^\/api\/maoying\/?/, '')
        // ── 静态样式：面板 CSS 正文（lib/base.css）按请求现读下发 ──────────
        // 客户端只注入 <link href="/api/maoying/client.css">，正文现读——
        // 改样式无需重启，GUI 刷新即生效（no-cache）。同前缀、已被围栏把关。
        if (route === 'client.css' && req.method === 'GET') {
          try {
            const css = await readFile(new URL('./lib/base.css', import.meta.url), 'utf8')
            res.writeHead(200, {
              'content-type': 'text/css; charset=utf-8',
              'content-length': Buffer.byteLength(css),
              'cache-control': 'no-cache',
            })
            res.end(css)
          } catch (err) {
            ctx.logger?.warn?.('maoying 创作台: client.css 读取失败: ' + String(err?.message ?? err))
            json(res, 500, { ok: false, error: sanitizeWithRoots(`client.css 不可用: ${err?.message ?? err}`) })
          }
          return
        }

        if (route === 'update-check' && req.method === 'GET') {
          // 新版检测（模仿 dsh-paoding）：三级源 + 缓存都在 lib/version.mjs，
          // 全失败也静默降级——这里只做转发，绝不影响面板主流程。
          // fresh=1（query，写法同 workspaces/check 路由的 searchParams）：
          // 手动检测更新，绕过 1h 缓存强制现测（getVersionInfo force）；
          // 用户在前端等结果，超时由 3s 放宽到 10s。缺省维持常态 3s。
          const fresh = url.searchParams.get('fresh') === '1'
          json(res, 200, {
            ok: true,
            ...(await getVersionInfo(fresh ? { force: true, timeoutMs: 10000 } : { timeoutMs: 3000 })),
          })
          return
        }

        if (route === 'self-update' && req.method === 'POST') {
          // 面板内一键升级：形态/profile 预检 + 版本预检后，在 profile 目录里
          // 直跑 `pnpm add dsh-maoying@<精确版本>`（pnpm 按候选链解析，细节与
          // 安全边界见 lib/self-update.mjs）。可预期的失败（dev-link /
          // unsupported-layout / profile-missing / no-target / pnpm-missing /
          // 超时 / 退出码非零 nonzero）统一 HTTP 200 + ok:false，kind 给客户端
          // 分流、message 经 sanitizeWithRoots 脱敏后透出；成功带 restartRequired:
          // true——装完的只是磁盘上的新包，运行中的进程仍是旧代码，必须重启
          // DeepSeek 才生效，客户端文案必须照实转述。本地已不落后线上时短路
          // kind: 'up-to-date'（不装 profile）。两个成功路径都顺带全局 CLI：
          // globalCli 原样透传（json 序列化不截字段；形状与失败不拖累整体的
          // 语义见 lib/self-update.mjs 文件头注「全局 CLI 顺带更新」节）。
          const r = await selfUpdate({ logger: ctx.logger })
          if (r.ok && r.kind === 'up-to-date') {
            json(res, 200, { ok: true, kind: 'up-to-date', from: r.from ?? null, globalCli: r.globalCli ?? null })
          } else if (r.ok) {
            json(res, 200, {
              ok: true, kind: r.kind, from: r.from ?? null, to: r.to ?? null,
              restartRequired: true, globalCli: r.globalCli ?? null,
            })
          } else {
            json(res, 200, { ok: false, kind: r.kind, error: sanitizeWithRoots(r.message ?? r.kind) })
          }
          return
        }

        if (route === 'host-debug' && req.method === 'GET') {
          // 现场诊断：宿主版本五级探针轨迹 + 形状判定。与 client.css 同级信任
          // 围栏（loopback + 可信 Host 才放行），只暴露版本与路径类信息。
          const home = resolveDshHome()
          const dbg = readHostVersionDebug(home)
          let shape = null
          try { shape = composeManagedRows(home, ctx.logger).shape } catch { /* 诊断信息尽力而为 */ }
          // 预设注册表内窥：每张 preset 的激活诊断只有注册表自己知道，防御式
          // 探测其服务面（方法名在宿主版本间可能变动，全部吞错尽力而为）。
          const jsonSafe = (v, depth = 0) => {
            if (depth > 4) return '…'
            try {
              if (v === null || v === undefined) return v
              if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v
              if (typeof v === 'function') return `[fn ${v.name || 'anon'}]`
              if (Array.isArray(v)) return v.slice(0, 50).map((x) => jsonSafe(x, depth + 1))
              if (v instanceof Map) return { __map: [...v.keys()].slice(0, 50) }
              if (v instanceof Set) return { __set: [...v].slice(0, 50).map((x) => jsonSafe(x, depth + 1)) }
              const out = {}
              for (const k of Object.keys(v).slice(0, 80)) out[k] = jsonSafe(v[k], depth + 1)
              return out
            } catch { return '[unserializable]' }
          }
          const registryDump = {}
          try {
            const svc = typeof ctx.get === 'function' ? ctx.get('agentPresets') : null
            if (svc && typeof svc.list === 'function') {
              // list() 返回每张 preset 的 {id,name,order,broken}——broken 即
              // 面板上显示的逐行激活诊断（注册表自带审计，一行一条不可用原因）。
              const rows = await svc.list()
              registryDump.presets = jsonSafe(rows)
            }
          } catch (e) { registryDump.error = String(e?.message ?? e) }
          // 出口统一过 sanitizeDeep + 工作区根扩展表：trace.via / argv / execPath /
          // cwd 带本机绝对路径，诊断照给、路径脱敏（与错误 message 同一纪律）。
          json(res, 200, {
            ok: true,
            hostVersion: dbg.version,
            trace: sanitizeDeep(dbg.trace, sanitizeWithRoots),
            shape,
            registry: registryDump,
            runtime: {
              argv: sanitizeDeep(process.argv, sanitizeWithRoots),
              execPath: sanitizeWithRoots(process.execPath),
              cwd: sanitizeWithRoots(process.cwd()),
              electron: process.versions?.electron ?? null,
              node: process.version,
            },
          })
          return
        }

        if (route === 'workspaces' && req.method === 'GET') {
          // 工作区清单：宿主注册表逐根探测 novel/project.yml，面板顶部
          // 工作区选择器取数（hasNovel 的排前由客户端做，这里保序即可）。
          json(res, 200, { ok: true, workspaces: listWorkspaces(ctx.workspaceRegistry) })
          return
        }

        if (route === 'state' && req.method === 'GET') {
          // 全量快照（§3 契约）：path 钉死在注册表白名单内后才进解析层；
          // 单个坏文件进 warnings 不炸快照。
          const novelDir = resolveNovelRoot(url.searchParams.get('path'), ctx.workspaceRegistry)
          json(res, 200, parseStateSnapshot(novelDir))
          return
        }

        if (route === 'check' && req.method === 'GET') {
          // 静态体检：checkProject 读章节 frontmatter 原文——快照会把越枚举
          // status 归一成 pending（人工改坏在面板里看不出来），这里原样透出
          // 问题清单，概览「静态体检」黄条取数。checkProject 自带的 ok 是
          // 「无 error」语义、summary 是 CLI 退出码原料，都不进面板契约
          // （§2 出参就是 { ok, problems }），客户端自己按 level 计数。
          const novelDir = resolveNovelRoot(url.searchParams.get('path'), ctx.workspaceRegistry)
          json(res, 200, { ok: true, problems: checkProject(novelDir).problems })
          return
        }

        if (route === 'chapter' && req.method === 'GET') {
          // 章节正文全文（抽屉用）：file 只认 chapters/ 下纯文件名；响应组装
          // 直传 readChapter 结果（五期起含对应章纲 outline 字段，无章纲为
          // null；0.1.19 起顶层与 outline 各带原文 hash——正文/章纲编辑保存
          // 的 base_hash 基线），照 §2 契约 { ok, file, frontmatter, body, hash, outline }。
          const novelDir = resolveNovelRoot(url.searchParams.get('path'), ctx.workspaceRegistry)
          json(res, 200, readChapter(novelDir, url.searchParams.get('file')))
          return
        }

        if (route === 'outline' && req.method === 'GET') {
          // 章纲全文（0.1.15，章纲弹层用）：file 只认 outlines/ 下合 vXX-cXXX
          // 规范的纯文件名；响应 { ok, file, words, body }——章纲纯 markdown
          // 无 frontmatter，body 即原文，words 为 CJK 计数。
          const novelDir = resolveNovelRoot(url.searchParams.get('path'), ctx.workspaceRegistry)
          json(res, 200, readOutlineFile(novelDir, url.searchParams.get('file')))
          return
        }

        if (route === 'style' && req.method === 'GET') {
          // 写作风格基准（0.1.19，写作风格 tab 取数）：novel/style.md 全文 +
          // 指纹（保存路由 base_hash 的基线）+ 插件模板全文（客户端用它预填
          // 默认基线创建）。found:false = 文件尚未创建，是常态不是错误。
          const novelDir = resolveNovelRoot(url.searchParams.get('path'), ctx.workspaceRegistry)
          const style = readStyleState(novelDir)
          json(res, 200, { ok: true, found: style.found, text: style.text, hash: style.hash, template: style.template })
          return
        }

        if (route === 'chapter-status' && req.method === 'POST') {
          const body = await readBody(req, res)
          const novelDir = resolveNovelRoot(body.path, ctx.workspaceRegistry)
          json(res, 200, mutateChapterStatus(novelDir, body.file, body.status))
          return
        }

        if (route === 'chapter-create' && req.method === 'POST') {
          // 从章纲建章（0.1.15，按单写作的未建章章纲一键建章）：chapters/
          // 落 status=pending 空章节（frontmatter 按模板、正文待写），建后走
          // 既有 pending 流转；已存在 409、章纲缺失 404、非章纲文件名 422。
          const body = await readBody(req, res)
          const novelDir = resolveNovelRoot(body.path, ctx.workspaceRegistry)
          json(res, 200, createChapterFromOutline(novelDir, body.file))
          return
        }

        if (route === 'foreshadow-status' && req.method === 'POST') {
          const body = await readBody(req, res)
          const novelDir = resolveNovelRoot(body.path, ctx.workspaceRegistry)
          json(res, 200, mutateForeshadowStatus(novelDir, body.id, body.status))
          return
        }

        if (route === 'phase' && req.method === 'POST') {
          const body = await readBody(req, res)
          const novelDir = resolveNovelRoot(body.path, ctx.workspaceRegistry)
          json(res, 200, mutatePhase(novelDir, body.phase))
          return
        }

        if (route === 'project-save' && req.method === 'POST') {
          const body = await readBody(req, res)
          const novelDir = resolveNovelRoot(body.path, ctx.workspaceRegistry)
          // base_hash = 面板表单载入时的 project.yml 指纹：外部改过 → 409 拒写
          // （人工改动保护）；旧客户端不带该字段 → undefined，跳过检查。
          json(res, 200, mutateProject(novelDir, body.values, { baseHash: body.base_hash }))
          return
        }

        if (route === 'style-save' && req.method === 'POST') {
          // 写作风格保存（0.1.19）：style.md 整文件覆写（纯 markdown 基准
          // 文档，无行级键位，整文件替换即最小手术）；base_hash 过期 → 409
          // 拒写（人工改动保护，与 project-save 同口径）；text 非 string 422。
          const body = await readBody(req, res)
          const novelDir = resolveNovelRoot(body.path, ctx.workspaceRegistry)
          json(res, 200, saveStyleText(novelDir, body.text, { baseHash: body.base_hash }))
          return
        }

        if (route === 'chapter-save' && req.method === 'POST') {
          // 章节正文保存（0.1.19，面板章节阅读页编辑态）：frontmatter 围栏
          // （含）之前逐字节保留、围栏后整段替换（正文是自由形态文本，无行级
          // 键位可手术）；base_hash 过期 → 409 拒写（人工改动保护，与
          // project-save 同口径）；body 非 string / 缺围栏 422、章节缺 404。
          // title 可选（0.1.25），提供则与正文同刀原子替换围栏内 title 行。
          const body = await readBody(req, res)
          const novelDir = resolveNovelRoot(body.path, ctx.workspaceRegistry)
          json(res, 200, mutateChapterBody(novelDir, body.file, body.body, { baseHash: body.base_hash, title: body.title }))
          return
        }

        if (route === 'outline-save' && req.method === 'POST') {
          // 章纲保存（0.1.19，章节阅读页章纲对照栏编辑态）：章纲纯 markdown
          // 无 frontmatter，整文件替换；file 认章节文件名或 stem，目标恒为
          // outlines/<stem>.md（不存在 404，v1 不做面板新建章纲）；base_hash
          // 检测同上；stem 不合 vXX-cXXX 规范 422。
          const body = await readBody(req, res)
          const novelDir = resolveNovelRoot(body.path, ctx.workspaceRegistry)
          json(res, 200, mutateOutlineBody(novelDir, body.file, body.body, { baseHash: body.base_hash }))
          return
        }

        if (route === 'file-source' && req.method === 'GET') {
          // 受管文件读（0.1.20「全量可编辑写面」，四条通用路由之一）：rel 白
          // 名单校验 + 结构口径在 panel-core（managedRelCheck / readManagedFile），
          // 路由只做围栏与分发。hash 为原文指纹——编辑态保存的 base_hash 基线。
          const novelDir = resolveNovelRoot(url.searchParams.get('path'), ctx.workspaceRegistry)
          json(res, 200, readManagedFile(novelDir, url.searchParams.get('rel')))
          return
        }

        if (route === 'file-save' && req.method === 'POST') {
          // 受管文件存：整文件覆写 + 保存时结构校验（解析失败/缺围栏 422）+
          // base_hash 过期 409（人工改动保护，与 project-save 同口径文案）。
          const body = await readBody(req, res)
          const novelDir = resolveNovelRoot(body.path, ctx.workspaceRegistry)
          json(res, 200, saveManagedFile(novelDir, body.rel, body.text, { baseHash: body.base_hash }))
          return
        }

        if (route === 'file-create' && req.method === 'POST') {
          // 受管文件建：已存在 409（绝不覆盖），结构校验同存（新角色卡/新章
          // 纲由客户端模板预填，服务端只验形状）。
          const body = await readBody(req, res)
          const novelDir = resolveNovelRoot(body.path, ctx.workspaceRegistry)
          json(res, 200, createManagedFile(novelDir, body.rel, body.text))
          return
        }

        if (route === 'file-delete' && req.method === 'POST') {
          // 受管文件删：不可逆，服务端不做二次确认（UI 层强制确认弹层）；
          // 白名单最严——账本 yml / md 实体卡 / outlines 之外只有 chapters/
          // 的删除（正文编辑走 chapter-save，通用存不开放防绕过状态机语义）。
          const body = await readBody(req, res)
          const novelDir = resolveNovelRoot(body.path, ctx.workspaceRegistry)
          json(res, 200, deleteManagedFile(novelDir, body.rel))
          return
        }

        if (route === 'rebuild-index' && req.method === 'POST') {
          const body = await readBody(req, res)
          const novelDir = resolveNovelRoot(body.path, ctx.workspaceRegistry)
          json(res, 200, rebuildIndex(novelDir))
          return
        }

        json(res, 404, { ok: false, error: `no such route: ${req.method} /api/maoying/${route}` })
      } catch (err) {
        // 错误原文（可能带本机绝对路径）留日志；对外 message 先脱敏。读体的
        // 413/408 已由 readBody 先回包再断开（err.responded），这里只留日志不
        // 重复回包；其余按 statusCode 回（读体断开 499/400、业务错误自带码），
        // 裸异常 500。
        ctx.logger?.warn?.('maoying 创作台: 请求处理失败: ' + String(err?.message ?? err))
        if (err?.responded) return
        json(res, Number.isInteger(err?.statusCode) ? err.statusCode : 500, {
          ok: false,
          error: sanitizeWithRoots(err?.message ?? String(err)),
        })
      }
    },
  })
}

// ── 安装主流程 ──────────────────────────────────────────────────────────────

/**
 * 幂等安装毛颖预设。步骤彼此独立、各自可失败：
 *   1) 预设文件落盘（不依赖 yaml，任何情况都先做）；
 *   2) .installed-version 标记（内容与当前版本一致即不重写）；
 *   3) 方法论技能落盘到 <home>/skills/maoying-*（不依赖 yaml，独立可失败）；
 *   4) patch 托管块（依赖 yaml；形态随宿主版本，见 composeManagedRows；写入
 *      层随环境，见 resolvePatchLayer——Android compat 壳或
 *      DSH_MAOYING_PATCH_LAYER=profile 时写 profile 层并清 home 层遗留块；
 *      yaml 缺席、组合源坏或宿主版本探测全败时跳过并 warn，下次启动自愈）。
 * ctx.argv（可选）：层解析用的 argv 注入缝（resolveProfilePatchPath 找
 *   --profile 用），缺省 process.argv。
 * 返回 { status, home, presetDir, copied, skillsCopied, blockAction, reason,
 * shape, hostVersion, patchLayer, patchPath }，status 取 'ok'（全链路完成）|
 * 'partial'（托管块未写，原因见 reason）；shape 为本次所选委派行形态
 *（'v1' | 'v2'）；skillsCopied 为本次有复制动作的技能目录名列表；patchLayer /
 * patchPath 为托管块的目标层与目标文件（'rejected'/partial 时是「将要写」的
 * 目标，供上层诊断）。
 */
export function ensurePresetInstalled(ctx = {}) {
  const logger = ctx?.logger ?? console
  const home = resolveDshHome()
  const version = pluginVersion() ?? '0.0.0'
  const sourceDir = path.join(PLUGIN_ROOT, 'presets', PRESET_ID)
  const presetDir = path.join(home, '.agent-presets', PRESET_ID)

  // 1) 预设文件：内容一致不写（逐字节比较），变化才覆盖。copyFileSync 必须在
  //    per-file try 之内——单文件失败（如目标只读 EACCES）只 warn，不能冲出
  //    主流程把后面的版本标记/技能落盘/托管块全跳过（违背「各自可失败」；
  //    失败文件下次启动自愈重试）。
  const copied = []
  mkdirSync(presetDir, { recursive: true })
  for (const file of PRESET_FILES) {
    try {
      if (syncFileIfChanged(path.join(sourceDir, file), path.join(presetDir, file))) copied.push(file)
    } catch (err) {
      logger.warn?.(`maoying-installer: 预设文件 ${file} 复制失败（已跳过，不影响其余文件）: ${err?.message ?? err}`)
    }
  }

  // 2) 版本标记：一致不重写（mtime 也是产物，少动一次是一次）
  let markerCurrent = false
  try {
    markerCurrent = !writeMarkerIfChanged(presetDir, version)
  } catch (err) {
    logger.warn?.(`maoying-installer: .installed-version 标记写入失败（不影响预设本体）: ${err?.message ?? err}`)
  }

  // 3) 方法论技能落盘（与 yaml 无关；装不上不拖累预设，下次启动自愈）
  let skillsCopied = []
  try {
    skillsCopied = installSkills(home, { version, logger })
  } catch (err) {
    logger.warn?.(`maoying-installer: 技能落盘失败（已跳过，不影响预设本体）: ${err?.message ?? err}`)
  }

  // 4) patch 托管块（v1 内联形状 / v2 AgentPreset 形状，随宿主版本切换）。
  //    写入层随环境选择（resolvePatchLayer）：默认 home 层 <home>/cordis.patch
  //    .yml；Android compat 壳每次启动会把 home 层 patch 重写坏（issue #1），
  //    命中壳启发式或环境变量点名时改写 profile 层 <home>/profiles/<name>/
  //    cordis.patch.yml（壳不碰该层，每次 boot 补写自愈）。profile 目录不存在
  //    退回 home 层并 warn；home 层模式下若 profile patch 已有本插件托管块
  //   （手工搬迁 / issue 作者本地补丁残留）只 warn 可能双声明，不自动删。
  const homePatchPath = path.join(home, 'cordis.patch.yml')
  let patchLayer = resolvePatchLayer(home)
  let patchPath = homePatchPath
  let profileName = null
  if (patchLayer === 'profile') {
    const profilePatchPath = resolveProfilePatchPath(home, ctx?.argv)
    if (profilePatchPath === null) {
      logger.warn?.(
        'maoying-installer: 当前按 profile 层策略写托管块，但 <home>/profiles/<name>/ 目录不存在（profile 尚未创建？）——本次退回 home 层',
      )
      patchLayer = 'home'
    } else {
      patchPath = profilePatchPath
      profileName = path.basename(path.dirname(profilePatchPath))
    }
  } else {
    const profilePatchPath = resolveProfilePatchPath(home, ctx?.argv)
    if (profilePatchPath !== null) {
      let profileText = null
      try {
        profileText = readFileSync(profilePatchPath, 'utf8')
      } catch { /* profile patch 不存在/读不了都无所谓——只做残留提示 */ }
      if (profileText !== null && profileText.includes(MANAGED_BEGIN)) {
        logger.warn?.(
          `maoying-installer: home 层与 profile 层（${profilePatchPath}）疑似都有 dsh-maoying 托管块，可能双声明——请择一保留（安装器不替你删）`,
        )
      }
    }
  }
  const layerLabel = patchLayer === 'profile' ? `profile 层（${profileName}）` : 'home 层'

  const composed = composeManagedRows(home, logger)
  const { shape, hostVersion } = composed
  if (composed.rows === null) {
    logger.warn?.(
      composed.reason === 'yaml-unavailable'
        ? 'maoying-installer: <home>/node_modules 下找不到 yaml 包，无法解析预设组合——' +
            '预设文件已复制，但 cordis.patch.yml 声明行本次跳过，下次宿主启动自动补写'
        : composed.reason === 'version-unknown'
          ? 'maoying-installer: 宿主版本探测全败，无法安全判定委派行形状' +
              '（误写 v1 内联会被 0.2.1-rc.2+ 宿主拒绝、五路委派全废）——' +
              '预设文件已复制，但 cordis.patch.yml 声明行本次跳过，下次宿主启动自动补写'
          : 'maoying-installer: 预设组合源解析失败——预设文件已复制，但 cordis.patch.yml 声明行本次跳过，' +
              '修复后下次宿主启动自动补写（详见上方 warn）',
    )
    return {
      status: 'partial',
      home,
      presetDir,
      copied,
      skillsCopied,
      blockAction: null,
      reason: composed.reason,
      shape,
      hostVersion,
      patchLayer,
      patchPath,
    }
  }

  const blockText = stringifyManagedBlock(composed.yaml, composed.rows)
  if (patchLayer === 'profile') {
    // 升级清理：home 层遗留托管块整段删除，防 home+profile 双声明（宿主对两
    // 层都挂 HMR，重复声明的实际后果是预设重复注册）。尽力而为——失败只
    // warn，不挡本次 profile 层写入。
    try {
      if (removeManagedBlockFromHome(home, { logger }) === 'removed') {
        logger.info?.('maoying-installer: 已清理 home 层遗留托管块（声明迁移到 profile 层）')
      }
    } catch (err) {
      logger.warn?.(`maoying-installer: home 层遗留托管块清理失败（不影响本次 profile 层写入）: ${err?.message ?? err}`)
    }
  }
  const blockAction = upsertManagedBlock(home, blockText, {
    versionMarkerCurrent: markerCurrent,
    logger,
    patchPath,
    yaml: composed.yaml,
    presetName: composed.presetName,
  })

  if (copied.length > 0) {
    logger.info?.(`maoying-installer: 预设文件已更新 ${PRESET_ID}: ${copied.join(', ')}`)
  }
  if (skillsCopied.length > 0) {
    logger.info?.(`maoying-installer: 方法论技能已落盘 <home>/skills: ${skillsCopied.join(', ')}`)
  }
  if (blockAction === 'skipped') {
    logger.info?.(`maoying-installer: 预设 ${PRESET_ID} 已就绪（v${version}，声明行与文件均无变化，托管块位于 ${layerLabel}）`)
  } else if (blockAction === 'updated') {
    logger.info?.(`maoying-installer: 托管块已按 v${version} 重写（${layerLabel}: ${patchPath}）`)
  } else if (blockAction === 'created') {
    logger.info?.(`maoying-installer: 托管块已写入 ${layerLabel}（v${version}）`)
  }
  // blockAction === 'rejected'：写盘前 YAML 自检未过，upsertManagedBlock 已带
  // 文件路径与解析错误 warn 过——这里不重复刷屏，动作经返回值透出，不抛。
  const listAgentsNote = shape === 'v2' && hostMergedSubagentListAgents(hostVersion)
    ? '，list-agents 行已按 0.2.2+ 并入形状剥离（issue #7）'
    : ''
  logger.info?.(
    shape === 'v2'
      ? `maoying-installer: 委派行形状 v2（AgentPreset，宿主 DSH ${hostVersion ?? '版本未知'}${listAgentsNote}）`
      : `maoying-installer: 委派行形状 v1（内联 persona/toolFilter，宿主 DSH ${hostVersion ?? '版本未知'}）`,
  )
  return { status: 'ok', home, presetDir, copied, skillsCopied, blockAction, reason: null, shape, hostVersion, patchLayer, patchPath }
}

/**
 * cordis 插件入口。任何失败只 warn 不抛——安装器绝不能弄死宿主启动。
 * @param {{ logger?: object, effect?: Function }} ctx - cordis context
 * @param {object} _config - 预留（一期无配置键）
 */
export function apply(ctx = {}, _config = {}) {
  const logger = ctx?.logger ?? console
  // 启动顺带清扫上次崩溃可能残留的托管块临时件（见 sweepStaleManagedBlockTmp；
  // 自吞错、只认本插件命名前缀且 mtime>1h，绝不影响启动）。
  try {
    sweepStaleManagedBlockTmp(resolveDshHome())
  } catch {
    /* 防御性兜底：函数本身不抛，这里再兜一层 */
  }
  try {
    ensurePresetInstalled({ logger })
  } catch (error) {
    logger.warn?.(`maoying-installer: 预设安装失败（已跳过，不影响宿主启动）: ${error?.message ?? error}`)
  }

  // 注：0.2.1-rc.2+ 的内联委派行守卫已由 v2 AgentPreset 形态适配（composeManagedRows
  // 按宿主版本自动选形状，所选形态带在安装日志里），不再需要降级提示。

  // 路由 disposer 挂接宿主生命周期（0.1.23，修「inactive context」面板瘫）：
  // 宿主 dsh CLI 的 runProfile 对 <home>/cordis.patch.yml 与 profile 级
  // cordis.patch.yml 都挂了 HMR 热重载（dsh-app-boot watchUserPatches），本插件
  // 安装器恰会在版本变化时重写 home patch 托管块——插件纤维随即被整树重建。
  // 若 disposer 不挂 ctx.effect，旧纤维销毁后 /api/maoying 路由残留在
  // webServer 表里（handler 闭包攥着死 ctx），新纤维 apply 又被 duplicate
  // prefix route 挡住，面板请求全落死 handler，报
  // `cannot get required service "workspaceRegistry" in inactive context`。
  // 挂接语义：ctx.effect 可用则挂（纤维销毁时 cordis 自动注销路由）；注册
  // 完成时纤维已销毁（effect 抛 INACTIVE_EFFECT 等）则立即手动注销，堵住
  // 「注册与销毁竞态」的残留窗口；宿主连 effect/on 都不提供时只 warn 提示
  // 路由可能残留（不主动注销——此时纤维活着，路由该留）。注销本身自吞错：
  // 卸载路径的失败不能炸宿主。
  const wireRouteDisposal = (dispose) => {
    const removeRoute = () => {
      try { dispose() } catch { /* 卸载路径绝不抛 */ }
    }
    try {
      if (typeof ctx.effect === 'function') {
        ctx.effect(() => removeRoute)
        return
      }
      if (typeof ctx.on === 'function') {
        ctx.on('dispose', removeRoute)
        return
      }
    } catch {
      // 注册完成时纤维已销毁（cordis effect 对 inactive context 抛
      // INACTIVE_EFFECT）：路由立即手动注销，不留残留。
      removeRoute()
      return
    }
    logger.warn?.('maoying-installer: 宿主 ctx 无 effect/on 生命周期接口，创作台路由在插件卸载后可能残留')
  }

  // 创作台路由（三期）：与安装段彼此独立——注册失败只 warn，面板不可用不
  // 拖累安装器语义。registerCreatorRoutes 是 async 函数，同步阶段不可能 throw
  //（异常一律进 rejected promise），外层 try 对它是永假防御——只挂 .catch
  // 一条兜底通道即可，异常不会冒出 apply。
  registerCreatorRoutes(ctx).then(wireRouteDisposal, (error) => {
    logger.warn?.(`毛颖创作台路由注册失败（面板不可用，其余功能不受影响）: ${error?.message ?? error}`)
  })
}
