/**
 * graph-theme.ts — 知识图谱主题取色
 *
 * G6 画布不吃 Tailwind class，需要从 OLume 的 CSS 变量（HSL 三元组，如 "224 58% 46%"）
 * 读出当前主题色并转成 canvas 可用的 hsl()/hsla() 字符串，从而适配全部深浅主题
 *（default/ocean/forest/slate/terminal × light/dark，主题 class 挂在 <html> 上）。
 *
 * - readGraphTheme()：每次调用实时读取，主题切换后需重新调用并触发 G6 重绘
 * - onGraphThemeChange()：监听 <html> class 变化，返回取消函数
 * - entityColor()：按 GBrain 实体类型（person/company/concept/deal/...）取色，
 *   优先用语义 token（info/success/warning/primary），未知类型按主色 hue 旋转派生，
 *   保证任意主题下颜色协调、深浅可读。
 */

/** HSL 颜色（角度 0-360，饱和度/亮度 0-100） */
export interface HslColor {
  h: number
  s: number
  l: number
}

/** 解析 Tailwind 风格的 CSS 变量值 "H S% L%"（也兼容 "H S% L% / A" 与 hsl() 写法） */
export function parseHslTriplet(raw: string): HslColor | null {
  const text = raw.trim()
  if (!text) return null
  const hslFn = /^hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%/i.exec(text)
  if (hslFn) {
    return { h: Number(hslFn[1]), s: Number(hslFn[2]), l: Number(hslFn[3]) }
  }
  const head = text.split('/')[0] ?? ''
  const parts = head.trim().split(/\s+/)
  if (parts.length < 3) return null
  const h = Number((parts[0] ?? '').replace('deg', ''))
  const s = Number((parts[1] ?? '').replace('%', ''))
  const l = Number((parts[2] ?? '').replace('%', ''))
  if (Number.isNaN(h) || Number.isNaN(s) || Number.isNaN(l)) return null
  return { h, s, l }
}

/** HSL → canvas 可用字符串 */
export function hslCss(c: HslColor, alpha = 1): string {
  const h = ((c.h % 360) + 360) % 360
  const s = Math.min(100, Math.max(0, c.s))
  const l = Math.min(100, Math.max(0, c.l))
  return alpha >= 1 ? `hsl(${h} ${s}% ${l}%)` : `hsl(${h} ${s}% ${l}% / ${alpha})`
}

/** 图谱画布所需的一整套主题色 */
export interface GraphTheme {
  /** 当前是否深色主题（决定描边/光晕强弱） */
  isDark: boolean
  /** 按实体类型取节点填充色（小写 entityType 传入） */
  entityColor: (entityType: string) => string
  /** 节点描边色（贴近画布底色，制造描边分离感） */
  nodeStroke: string
  /** 节点标签文字色 */
  nodeLabel: string
  /** 节点标签背板色（半透明，避免与边重叠时糊字） */
  nodeLabelBackground: string
  /** 边线颜色 */
  edgeStroke: string
  /** 边标签文字色 */
  edgeLabel: string
  /** 选中态描边/光晕色（主题主色） */
  selected: string
  /** 搜索命中高亮色（主题警告色，与选中主色区分） */
  highlight: string
}

/** 从 <html> 计算样式读取一个 HSL 变量；缺省回退到 default 浅色值 */
function readVar(name: string, fallback: HslColor): HslColor {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name)
  return parseHslTriplet(raw) ?? fallback
}

/** 稳定字符串 hash（未知实体类型派生色用） */
function hashString(text: string): number {
  let hash = 5381
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0
  }
  return Math.abs(hash)
}

/** 主色按固定色相偏移派生同族色（保持主题的饱和度/亮度，观感协调） */
function derive(base: HslColor, hueOffset: number, lShift = 0): HslColor {
  return { h: base.h + hueOffset, s: base.s, l: Math.min(92, Math.max(18, base.l + lShift)) }
}

/**
 * 读取当前主题，产出图谱取色方案。
 * 语义映射（与 Worker_Mock 的演示实体类型对齐，未知类型走 hash 派生）：
 * - person/人员      → --info（友好蓝）
 * - company/组织/供应商 → --success（绿）
 * - deal/合同/订单    → --warning（琥珀）
 * - concept/概念/标签  → --primary（品牌主色）
 * - doc/文档/页面      → 主色 +180° 派生
 */
export function readGraphTheme(): GraphTheme {
  const isDark = document.documentElement.classList.contains('dark')
  const primary = readVar('--primary', { h: 224, s: 58, l: 46 })
  const info = readVar('--info', { h: 212, s: 80, l: isDark ? 62 : 55 })
  const success = readVar('--success', { h: 126, s: 34, l: isDark ? 62 : 43 })
  const warning = readVar('--warning', { h: 40, s: 88, l: isDark ? 64 : 48 })
  const foreground = readVar('--foreground', { h: 220, s: 10, l: isDark ? 96 : 27 })
  const mutedForeground = readVar('--muted-foreground', { h: 214, s: 10, l: isDark ? 62 : 46 })
  const border = readVar('--border', { h: 214, s: 15, l: isDark ? 25 : 90 })
  const card = readVar('--card', { h: 0, s: 0, l: isDark ? 15 : 100 })
  const contentArea = readVar('--content-area', { h: 0, s: 0, l: isDark ? 15 : 100 })

  const docColor = derive(primary, 180, isDark ? 8 : 4)
  const derivedPool: HslColor[] = [
    derive(primary, 40),
    derive(primary, -40),
    derive(primary, 90),
    derive(primary, -90),
    derive(primary, 140),
    derive(primary, -140),
    derive(primary, 60),
    derive(primary, -60),
  ]

  const entityColor = (entityType: string): string => {
    const t = entityType.trim().toLowerCase()
    if (/person|people|user|member|员工|人员/.test(t)) return hslCss(info)
    if (/company|org|vendor|supplier|enterprise|公司|组织|供应商/.test(t)) return hslCss(success)
    if (/deal|contract|order|agreement|合同|订单|协议/.test(t)) return hslCss(warning)
    if (/concept|topic|category|tag|domain|概念|标签|分类/.test(t)) return hslCss(primary)
    if (/doc|file|page|article|note|文档|页面/.test(t)) return hslCss(docColor)
    if (!t) return hslCss(derive(primary, 20))
    return hslCss(derivedPool[hashString(t) % derivedPool.length] ?? derive(primary, 20))
  }

  return {
    isDark,
    entityColor,
    nodeStroke: hslCss(card),
    nodeLabel: hslCss(foreground),
    nodeLabelBackground: hslCss(contentArea, 0.72),
    edgeStroke: hslCss(isDark ? derive(border, 0, 14) : derive(border, 0, -8), 0.9),
    edgeLabel: hslCss(mutedForeground),
    selected: hslCss(primary),
    highlight: hslCss(warning),
  }
}

/**
 * 监听主题切换（<html> 的 class 变化，见 atoms/theme.ts 的切换实现）。
 * 回调去抖到下一帧合并执行；返回取消监听函数。
 */
export function onGraphThemeChange(callback: () => void): () => void {
  let scheduled = false
  const observer = new MutationObserver(() => {
    if (scheduled) return
    scheduled = true
    requestAnimationFrame(() => {
      scheduled = false
      callback()
    })
  })
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  return () => observer.disconnect()
}
