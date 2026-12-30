/**
 * dsh-write-rule-guard — host 半身。
 * 状态机：被拦截工具失败时把当前回合切到「禁用 pwsh」态，之后某次写入成功则解除禁用。
 * 工具真正执行前拦截写入内容；拒绝文案完全由各规则 message 决定，填完占位符后即单行结果。
 * 「失败」指内容命中规则被本插件拒掉、或执行返回错误；「成功」指内容未命中规则且该调用真实执行无错。
 * 错误信息命中 exemptErrors 任一字符串的失败不计入状态，既不禁用也不解除，状态保持原样。
 * 拦截模式 mode 决定非规则拦截的失败算不算：all 是旧行为，任何失败都禁用 pwsh；guard 只认规则拦截。
 * 会话级 sessionModes 按会话覆盖 mode，值为 inherit 时跟随全局。
 * 禁 pwsh 态只在本回合内生效，回合边界一律重置为允许。
 * 配置结构：enabled 总开关 + mode 拦截模式 + sessionModes 会话模式 + rules 规则列表 + extraTools 额外工具列表 + exemptErrors 放过的失败列表。
 * 遍历所有启用的规则，任一命中即拦；拒绝文案完全由各规则 message 决定，多规则命中时按顶层 joiner 拼接。
 * 配置经 cordis 配置文件注入，正则匹配、报错文案均来自配置文件；代码不内置默认规则，rules 为空即不拦截。
 * extraTools 让用户自行配置额外拦截的工具与参数名，默认值由 cordis.patch.yml 注入，代码不兜底。
 *
 * 配置字段全部声明为 volatile，因此会进入活动 profile 的插件设置表单；设置页由 client 半身自建，
 * 用来逐条开关规则，写入仍落在 profile 的 Cordis patch 里，和手改配置文件等价。
 */

import type { Volatile } from '@deepseek-ai/cordis'
import { parsePatch, PatchParseError } from '@deepseek-ai/dsh-fs-patch'
import Schema from '@deepseek-ai/schemastery'

/** 插件名，与 cordis.patch.yml 的 name 一致。 */
export const name = 'dsh-write-rule-guard'

/** 只需要可选的 settings 服务，声明为 inject 之外由 apply 内部按需子级订阅，缺了也能跑。 */
export const inject: string[] = []

/** 默认 pwsh 拦截文案：处于禁 pwsh 态时使用。{reason} 占位符可嵌入最近一次拦截失败理由。 */
export const DEFAULT_PWSH_MESSAGE =
  'あー！坏孩子被抓住啦！用 pwsh 绕过可不行哦！先改对了再来吧！'
/** 单条拦截规则。 */
export interface Rule {
  /** 该条规则是否启用。 */
  enabled: boolean
  /** 设置页里显示的名字；留空则显示正则本身。 */
  title?: string
  /** 匹配禁止出现字符的正则，需提供有效字符串，缺省该规则的条目会被丢弃。 */
  pattern: string
  /** 拦截时报给模型的文案，支持 {file}、{count}、{lines}、{pattern} 占位符；整条输出即此文案填占位符后的单行结果。 */
  message: string
}

/** 拦截模式：all 为旧行为，非规则拦截的失败同样禁用 pwsh；guard 只认规则拦截。 */
export type GuardMode = 'all' | 'guard'

/** 会话级拦截模式：inherit 表示跟随全局 mode。 */
export type SessionGuardMode = GuardMode | 'inherit'

/** 插件解析后的配置。 */
export interface Config {
  /** 总开关：是否启用拦截。 */
  enabled: boolean
  /** 全局拦截模式，默认 all 即旧行为；guard 只在本插件规则拦截后禁用 pwsh。 */
  mode: GuardMode
  /** 会话级拦截模式，键为会话 id，值为 all / guard / inherit，缺省跟随全局。 */
  sessionModes: Record<string, SessionGuardMode>
  /** 多规则命中时拼接各规则文案所用的分隔符，默认单个空格；填 \n 可换行，由配置决定。 */
  joiner: string
  /** 处于禁 pwsh 态时拦截 pwsh 所用的文案，支持 {reason} 占位符嵌入最近一次失败理由；空则用内置默认文案。禁 pwsh 态指本回合内某次被拦截工具失败。 */
  pwshMessage: string
  /** 规则列表，每条含 enabled / title / pattern / message；为空则不拦截，默认规则由配置注入而非代码兜底。 */
  rules: Rule[]
  /** 额外拦截的工具列表，每项含 name 与 contentKey；默认值由 patch 注入，为空则只拦截内置的 edit / write。 */
  extraTools: ExtraTool[]
  /** 会话级豁免：键为会话 id，值为该会话额外关掉的规则 pattern 列表。 */
  sessionOverrides: Record<string, string[]>
  /** 放过的失败：写入工具返回的错误信息包含其中任一字符串时不进入禁 pwsh 态，状态保持原样。 */
  exemptErrors: string[]
}

/** schema 解析出的配置形态：volatile 字段是带 .get() 的稳定引用，不是普通值。 */
interface ConfigOutput {
  /** 总开关的实时引用。 */
  enabled: Volatile<boolean>
  /** 全局拦截模式的实时引用。 */
  mode: Volatile<GuardMode>
  /** 会话级拦截模式的实时引用。 */
  sessionModes: Volatile<Record<string, SessionGuardMode>>
  /** 多规则文案拼接符的实时引用。 */
  joiner: Volatile<string>
  /** 禁 pwsh 文案的实时引用。 */
  pwshMessage: Volatile<string>
  /** 规则列表的实时引用。 */
  rules: Volatile<Rule[]>
  /** 额外拦截工具的实时引用。 */
  extraTools: Volatile<ExtraTool[]>
  /** 会话级豁免的实时引用。 */
  sessionOverrides: Volatile<Record<string, string[]>>
  /** 放过的失败的实时引用。 */
  exemptErrors: Volatile<string[]>
}

/**
 * 配置 schema。字段全部用 .volatile() 声明，设置服务才会把它们投影成表单，
 * 浏览器端也才能读到解析后的值；默认值与 cordis.patch.yml 注入的一致，空 rules 即不拦截。
 */
export const Config: Schema<{
  enabled?: boolean
  mode?: GuardMode
  sessionModes?: Record<string, SessionGuardMode>
  joiner?: string
  pwshMessage?: string
  rules?: Rule[]
  extraTools?: ExtraTool[]
  sessionOverrides?: Record<string, string[]>
  exemptErrors?: string[]
}, ConfigOutput> = Schema.object({
  enabled: Schema.boolean().default(true).volatile(),
  mode: Schema.union([Schema.const('all'), Schema.const('guard')]).default('all').volatile(),
  sessionModes: Schema.dict(Schema.union([Schema.const('all'), Schema.const('guard'), Schema.const('inherit')])).default({}).volatile(),
  joiner: Schema.string().default(' ').volatile(),
  pwshMessage: Schema.string().default(DEFAULT_PWSH_MESSAGE).volatile(),
  rules: Schema.array(Schema.object({
    enabled: Schema.boolean().default(true),
    title: Schema.string().default(''),
    pattern: Schema.string().required(),
    message: Schema.string().default(''),
  })).default([]).volatile(),
  extraTools: Schema.array(Schema.object({
    name: Schema.string().required(),
    contentKey: Schema.string().required(),
    kind: Schema.const('patch'),
  })).default([]).volatile(),
  sessionOverrides: Schema.dict(Schema.array(Schema.string())).default({}).volatile(),
  exemptErrors: Schema.array(Schema.string()).default([]).volatile(),
})

/**
 * 额外拦截的工具配置。
 * 文件路径参数固定按 file_path 读取，路径字段名不同的工具命中规则时 {file} 会填成「未知路径」。
 */
export interface ExtraTool {
  /** 工具名，如 edit_remote；与内置 edit / write / apply_patch 同名时会覆盖内置映射。 */
  name: string
  /** 承载新内容的参数字段名，如 new_string、content 或 input。 */
  contentKey: string
  /** 工具形态：省略按普通文本检查，patch 按补丁解析并检查 add 正文与 update 各 hunk 的 newLines。 */
  kind?: 'patch'
}

/**
 * 读一个配置字段。schema 里声明了 volatile 的字段会被解析成稳定引用，取值要经过 .get()；
 * 普通字段原样返回。两种形态都接受，配置对象直接手写时也能用。
 * @param value - 字段的原始值或引用。
 * @returns 字段的实际值，缺省时为 undefined。
 */
function configValue<T>(value: unknown): T | undefined {
  if (value !== null && (typeof value === 'object' || typeof value === 'function')
    && typeof (value as { get?: unknown }).get === 'function') {
    return (value as { get: () => T | undefined }).get()
  }
  return value as T | undefined
}

/** 规整 cordis 配置；rules 为空即不拦截，代码不内置默认规则。丢弃缺 pattern 的条目。 */
export function normalizeConfig(config: Partial<Config> = {}): Config {
  const fields = config as Partial<Record<keyof Config, unknown>>
  const enabledRaw = configValue<boolean>(fields.enabled)
  const enabled = enabledRaw !== undefined ? enabledRaw !== false : true
  const modeRaw = configValue<string>(fields.mode)
  const mode: GuardMode = modeRaw === 'guard' ? 'guard' : 'all'
  const sessionModesRaw = configValue<Record<string, SessionGuardMode>>(fields.sessionModes)
  const sessionModes: Record<string, SessionGuardMode> = {}
  if (sessionModesRaw !== undefined && sessionModesRaw !== null && typeof sessionModesRaw === 'object') {
    for (const [sessionId, value] of Object.entries(sessionModesRaw)) {
      if (value === 'all' || value === 'guard' || value === 'inherit') sessionModes[sessionId] = value
    }
  }
  const joinerRaw = configValue<string>(fields.joiner)
  const joiner = typeof joinerRaw === 'string' ? joinerRaw : ' '
  const pwshRaw = configValue<string>(fields.pwshMessage)
  const pwshMessage = typeof pwshRaw === 'string' && pwshRaw.trim() !== ''
    ? pwshRaw
    : DEFAULT_PWSH_MESSAGE
  const rulesRaw = configValue<Rule[]>(fields.rules)
  const rawRules = Array.isArray(rulesRaw) ? rulesRaw : []
  const rules: Rule[] = rawRules
    .filter((rule) => rule !== null && typeof rule === 'object'
      && typeof rule.pattern === 'string' && rule.pattern.trim() !== '')
    .map((rule) => ({
      enabled: rule.enabled !== undefined ? rule.enabled !== false : true,
      title: typeof rule.title === 'string' ? rule.title : '',
      pattern: rule.pattern,
      message: typeof rule.message === 'string' ? rule.message : '',
    }))
  const extraRaw = configValue<ExtraTool[]>(fields.extraTools)
  const rawExtra = Array.isArray(extraRaw) ? extraRaw : []
  const overridesRaw = configValue<Record<string, string[]>>(fields.sessionOverrides)
  const sessionOverrides: Record<string, string[]> = {}
  if (overridesRaw !== undefined && overridesRaw !== null && typeof overridesRaw === 'object') {
    for (const [sessionId, patterns] of Object.entries(overridesRaw)) {
      if (!Array.isArray(patterns)) continue
      sessionOverrides[sessionId] = patterns.filter((item): item is string => typeof item === 'string')
    }
  }
  const extraTools: ExtraTool[] = rawExtra
    .filter((t) => t !== null && typeof t === 'object'
      && typeof t.name === 'string' && t.name.trim() !== ''
      && typeof t.contentKey === 'string' && t.contentKey.trim() !== '')
    .map((t) => ({
      name: t.name,
      contentKey: t.contentKey,
      ...(t.kind === 'patch' ? { kind: 'patch' as const } : {}),
    }))
  const exemptRaw = configValue<string[]>(fields.exemptErrors)
  const exemptErrors = (Array.isArray(exemptRaw) ? exemptRaw : [])
    .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
  return { enabled, mode, sessionModes, joiner, pwshMessage, rules, extraTools, sessionOverrides, exemptErrors }
}

/** 一处匹配的位置。 */
export interface Match {
  /** 1 基行号。 */
  line: number
  /** 1 基列号。 */
  col: number
  /** 以该处为中心的上下文片段。 */
  snippet: string
}

/** 编译用户正则；非法正则返回 null，由调用方保守放行。 */
export function compilePattern(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern, 'gu')
  } catch {
    return null
  }
}

/** 扫描文本，返回匹配位置清单，每项含行号、列号与上下文片段。 */
export function findMatches(content: string, pattern: string): Match[] {
  const re = compilePattern(pattern)
  if (!re) return []
  const hits: Match[] = []
  const lines = content.split('\n')
  for (let i = 0; i < lines.length; i++) {
    re.lastIndex = 0
    const line = lines[i]
    let m: RegExpExecArray | null
    while ((m = re.exec(line)) !== null) {
      const col = m.index + 1
      const from = Math.max(0, m.index - 10)
      const to = Math.min(line.length, m.index + 11)
      hits.push({
        line: i + 1,
        col,
        snippet: (from > 0 ? '…' : '') + line.slice(from, to) + (to < line.length ? '…' : ''),
      })
    }
  }
  return hits
}

/** 提取命中所在的不重复行号并按升序排列，供 {lines} 占位符使用。 */
export function collectLines(hits: Match[]): number[] {
  return [...new Set(hits.map((h) => h.line))].sort((a, b) => a - b)
}

/** 替换报错文案里的占位符。{lines} 填充为不重复行号的逗号分隔纯数字列表。 */
export function fillMessage(template: string, ctx: { file: string; count: number; pattern: string; lines: string }): string {
  return template
    .replaceAll('{file}', ctx.file)
    .replaceAll('{count}', String(ctx.count))
    .replaceAll('{lines}', ctx.lines)
    .replaceAll('{pattern}', ctx.pattern)
}

/** 生成单条规则的拒绝原因：仅按规则 message 填占位符，结果一行、完全由配置决定，不追加任何明细。 */
export function buildReason(message: string, file: string, hits: Match[], pattern: string): string {
  const lines = collectLines(hits).join(', ')
  return fillMessage(message, { file, count: hits.length, pattern, lines })
}

/**
 * 对内容做多重报错检查。返回 null 表示放行，否则返回用配置 joiner 拼接的拒绝文本。
 * 各规则文案即填占位符后的单行结果；多条命中时按顶层 joiner 拼接，默认单个空格。
 */
export function checkContent(content: string, config: Config, file: string, skipPatterns: readonly string[] = []): string | null {
  const reasons: string[] = []
  for (const rule of config.rules) {
    if (rule.enabled !== true) continue
    if (skipPatterns.includes(rule.pattern)) continue
    const hits = findMatches(content, rule.pattern)
    if (hits.length === 0) continue
    reasons.push(buildReason(rule.message, file, hits, rule.pattern))
  }
  return reasons.length > 0 ? reasons.join(config.joiner) : null
}

/**
 * 复用官方 parsePatch 解析补丁，提取各写入操作的目标路径与新内容，
 * 对 add 取全文、对 update 取各 hunk 的 newLines，与 edit 检查 new_string 语义一致。
 * 补丁语法非法时返回空列表，交由工具本身报错。
 */
export function extractPatchContents(patch: string): Array<{ file: string; content: string }> {
  let operations
  try {
    operations = parsePatch(patch)
  } catch (error) {
    if (error instanceof PatchParseError) return []
    throw error
  }
  const items: Array<{ file: string; content: string }> = []
  for (const operation of operations) {
    if (operation.kind === 'add') {
      if (operation.content !== '') items.push({ file: operation.path || '未知路径', content: operation.content })
    } else if (operation.kind === 'update') {
      const content = operation.hunks.flatMap((hunk) => hunk.newLines).join('\n')
      if (content !== '') items.push({ file: (operation.moveTo ?? operation.path) || '未知路径', content })
    }
  }
  return items
}

/** 对补丁中的各写入内容按文件执行规则检查，语义与 edit 检查 new_string 一致。 */
export function checkPatchContent(patch: string, config: Config, skipPatterns: readonly string[] = []): string | null {
  const items = extractPatchContents(patch)
  if (items.length === 0) return null
  const reasons: string[] = []
  for (const { file, content } of items) {
    const reason = checkContent(content, config, file, skipPatterns)
    if (reason !== null) reasons.push(reason)
  }
  return reasons.length > 0 ? reasons.join(config.joiner) : null
}

/** 内置拦截工具各自承载新内容的参数字段与形态。 */
interface ToolSpec {
  contentKey: string
  kind?: 'patch'
}

const FILE_PATH_KEY = 'file_path'
const BUILTIN_TOOLS: Record<string, ToolSpec> = {
  edit: { contentKey: 'new_string' },
  write: { contentKey: 'content' },
  apply_patch: { contentKey: 'input', kind: 'patch' },
}

/**
 * 插件入口：按被拦截工具的成败维护「禁 pwsh」状态机。
 * 状态机规则：
 * - 内容命中规则被拦 → 一律进入禁 pwsh 态，记录该规则理由，两种模式相同；
 * - 真实执行返回错误 → all 模式进入禁 pwsh 态；guard 模式不管，状态保持原样；
 * - 失败理由命中 exemptErrors 任一字符串 → 不计入状态，既不禁用也不解除，状态保持原样；
 * - 被拦截工具成功，即内容未命中规则且真实执行无错 → 解除禁 pwsh 态，两种模式相同；
 * - 处于禁 pwsh 态时，本会话的 pwsh 一律拦截，文案用 pwshMessage 并把 {reason} 替换为最近一次失败理由；
 * - 禁态只在本回合内生效，回合边界一律重置为允许 pwsh。
 * 拦截工具：edit、write、apply_patch、edit_remote、write_remote、apply_patch_remote。
 * 拦截模式由全局 mode 决定，会话级 sessionModes 优先，值为 inherit 时回落到全局。
 * 配置来自 cordis 配置文件的 enabled / mode / rules / extraTools；浏览器端设置页可逐条开关规则与选择模式，
 * 写入仍通过 settings 服务落回 profile 的 Cordis patch，与手改配置文件等价。
 * @param ctx - 宿主上下文。
 * @param config - cordis 配置，含 enabled / mode / sessionModes / rules / extraTools 可选字段。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function apply(ctx: any, config: Partial<Config> = {}): void {
  // 有 settings 服务时声明本实例自带页面，设置服务不再为它生成自动表单；规则开关页由 client 半身绘制。
  if (typeof ctx.inject === 'function') {
    ctx.inject(['settings'], (settingsCtx: any) => {
      settingsCtx.effect(() => settingsCtx.settings.configure({ auto: false }, ctx.fiber))
    })
  }
  const source: () => Config = () => normalizeConfig(config)
  /** 合并内置和配置的 extraTools，返回完整的工具 → 规格映射；extraTools 中与内置同名的条目会覆盖内置。 */
  const getToolSpecs = (cfg: Config): Record<string, ToolSpec> => {
    const specs: Record<string, ToolSpec> = { ...BUILTIN_TOOLS }
    for (const t of cfg.extraTools) {
      specs[t.name] = { contentKey: t.contentKey, ...(t.kind === 'patch' ? { kind: 'patch' } : {}) }
    }
    return specs
  }
  /** 取本会话生效的拦截模式：会话覆盖优先，inherit 或未设置时回落到全局。 */
  const modeOf = (cfg: Config, scope: string | null): GuardMode => {
    if (scope === null) return cfg.mode
    const sessionMode = cfg.sessionModes[scope]
    return sessionMode === 'all' || sessionMode === 'guard' ? sessionMode : cfg.mode
  }
  const locked = new Map<string, string>()
  // 回合开始或结束时重置禁态，避免泄漏到下一个用户回合；禁态也会在成功写入后解除
  ctx.on('session/event', (session: any, event: any) => {
    if (event.type === 'turn/start' || event.type === 'turn/end') locked.delete(session.id)
  })
  const setLocked = (scope: string | null, reason: string): void => {
    if (scope !== null) locked.set(scope, reason)
  }
  const lockedReason = (scope: string | null): string | undefined =>
    scope !== null ? locked.get(scope) : undefined
  // pre-execute：内容规则命中视为写入工具失败，立即禁用 pwsh；pwsh 在禁态时被拦
  ctx.on('tools/pre-execute', async (exec: any, next: () => Promise<unknown>) => {
    const cfg = source()
    if (cfg.enabled !== true) return next()
    const scope = exec.agent?.id ?? null
    if (exec.name === 'pwsh') {
      const reason = lockedReason(scope)
      if (reason !== undefined) {
        return { kind: 'deny', reason: cfg.pwshMessage.replaceAll('{reason}', reason) }
      }
      return next()
    }
    const toolSpecs = getToolSpecs(cfg)
    const spec = toolSpecs[exec.name]
    if (!spec) return next()
    const args = exec.arguments
    const newContent = typeof args?.[spec.contentKey] === 'string' ? args[spec.contentKey] : undefined
    if (newContent === undefined || newContent === '') return next()
    // 会话级豁免：当前会话单独关掉的规则不再检查。
    const skipped = scope !== null ? cfg.sessionOverrides[scope] ?? [] : []
    const reason = spec.kind === 'patch'
      ? checkPatchContent(newContent, cfg, skipped)
      : checkContent(newContent, cfg, typeof args?.[FILE_PATH_KEY] === 'string' ? args[FILE_PATH_KEY] : '未知路径', skipped)
    if (reason === null) return next()
    setLocked(scope, reason)
    return { kind: 'deny', reason }
  })
  // post-execute：内容未被规则拦的写入工具走真实执行，用结果成败收口状态。
  // 规则拦掉的调用也会以 isError 结果流经此处，禁态已在 pre-execute 设好，无需重复处理。
  ctx.on('tools/post-execute', async (exec: any, result: any, next: () => Promise<unknown>) => {
    const cfg = source()
    if (cfg.enabled !== true) return next()
    const toolSpecs = getToolSpecs(cfg)
    if (!toolSpecs[exec.name]) return next()
    const scope = exec.agent?.id ?? null
    if (result?.isError === true) {
      // guard 模式只认规则拦截，普通执行失败不管，状态保持原样。
      if (modeOf(cfg, scope) === 'guard') return next()
      const message = typeof result?.error?.message === 'string' && result.error.message.trim() !== ''
        ? result.error.message
        : '写入工具执行失败'
      // 放过的失败：错误信息命中豁免串时维持原状态，既不解锁也不锁定。
      if (cfg.exemptErrors.some((item) => message.includes(item))) return next()
      setLocked(scope, message)
    } else if (scope !== null) {
      // 真实执行成功 → 解除禁 pwsh 态
      locked.delete(scope)
    }
    return next()
  })
}
