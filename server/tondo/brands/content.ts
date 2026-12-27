import { parseFragment, serialize } from 'parse5'
import { newInlineData } from '../../../shared/inlineData.ts'
import { z } from 'zod'
import type { BrandContent, BrandSave, BrandSnapshot } from '../../../shared/brands.ts'
import {
  aliasOf,
  isThemeName,
  TOKEN_TYPES,
  isTokenName,
  MAX_TOKEN_THEMES,
  MAX_TOKENS,
  normalizeTokenName,
  normalizeTokenValue,
  type DesignTokenInput,
  type TokenType,
} from '../../../shared/designTokens.ts'
import { MAX_GUIDELINE_CHARS } from '../../actions/guidelines.ts'
import { BrandError } from './errors.ts'

const label = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\r\n]+$/)
const token = z.strictObject({
  type: z.enum(TOKEN_TYPES).optional(),
  name: z.string().trim().min(1).max(128),
  value: z.string().trim().max(512),
})
const tokens = z.array(token).max(MAX_TOKENS)
const asset = z.strictObject({ name: label, assetId: z.string().regex(/^[\w-]{1,128}$/) })
const saveSchema = z.strictObject({
  name: label,
  visibility: z.enum(['personal', 'organization', 'platform']),
  base: z
    .strictObject({ id: z.string().regex(/^[\w-]{1,128}$/), version: z.int().positive().max(2147483646) })
    .optional(),
  content: z.strictObject({
    logos: z.array(asset).max(32),
    assets: z.array(asset).max(100),
    colors: tokens,
    typography: tokens,
    spacing: tokens,
    variants: z.array(z.strictObject({ name: label, colors: tokens })).max(MAX_TOKEN_THEMES),
    guidelines: z.string().trim().max(MAX_GUIDELINE_CHARS),
    components: z
      .array(z.strictObject({ name: label, html: z.string().trim().min(1).max(MAX_GUIDELINE_CHARS) }))
      .max(50),
  }),
})

export function validatedSave(raw: BrandSave) {
  const result = saveSchema.safeParse(raw)
  if (!result.success) {
    const issue = result.error.issues[0]!
    throw new BrandError(400, `${issue.path.join('.') || 'Brand kit'} — ${issue.message}`)
  }
  const input = result.data
  const json = JSON.stringify(input)
  if (json.includes('\\u0000') || /[?&]td_asset=/i.test(json))
    throw new BrandError(400, 'Remove invalid characters or temporary asset links')
  const { content } = input
  if (!content.guidelines && !Object.values(content).some((item) => item.length))
    throw new BrandError(400, 'Add something to this brand kit before saving')
  brandTokens(content)
  return input
}

function layoutType(name: string): TokenType {
  for (const type of ['radius', 'opacity', 'container', 'breakpoint'] as const) {
    if (name === '--' + type || name.startsWith('--' + type + '-')) return type
  }
  return 'spacing'
}

function typographyType(name: string): TokenType {
  if (/^--(font-weight|weight)(-|$)/.test(name)) return 'fontWeight'
  if (/^--(text|font-size|size)(-|$)/.test(name)) return 'fontSize'
  if (/^--(leading|line-height)(-|$)/.test(name)) return 'lineHeight'
  if (/^--(tracking|letter-spacing)(-|$)/.test(name)) return 'letterSpacing'
  return 'fontFamily'
}

function valueOf(raw: string) {
  const value = normalizeTokenValue(raw)
  if (!value || /url\s*\(|\/\*/i.test(value)) throw new BrandError(400, 'Use one CSS value per token')
  return value
}

// Keep CSS custom property names intact. A kit must be usable without
// relying on an alias that only exists on the source canvas.
export function brandTokens(content: BrandContent) {
  const byName = new Map<string, DesignTokenInput>()
  for (const group of ['colors', 'typography', 'spacing'] as const) {
    for (const item of content[group]) {
      const name = normalizeTokenName(item.name)
      if (!isTokenName(name) || byName.has(name)) throw new BrandError(400, `Invalid or repeated token “${name}”`)
      const inferred = group === 'colors' ? 'color' : group === 'spacing' ? layoutType(name) : typographyType(name)
      const type = item.type ?? inferred
      if ((type === 'color') !== (group === 'colors')) throw new BrandError(400, 'Colors must use color tokens')
      byName.set(name, { name, type, value: valueOf(item.value) })
    }
  }
  if (byName.size > MAX_TOKENS) throw new BrandError(400, `A kit can have at most ${MAX_TOKENS} tokens`)
  const themes = new Set<string>()
  for (const variant of content.variants) {
    const theme = variant.name.toLowerCase().replace(/\s+/g, '-')
    if (!isThemeName(theme) || themes.has(theme) || !variant.colors.length)
      throw new BrandError(400, `Invalid, empty or repeated variant “${variant.name}”`)
    themes.add(theme)
    for (const item of variant.colors) {
      const token = byName.get(normalizeTokenName(item.name))
      if (token?.type !== 'color' || Object.hasOwn(token.themes ?? {}, theme))
        throw new BrandError(400, `Each variant color must match a different base color — ${item.name}`)
      token.themes = { ...token.themes, [theme]: valueOf(item.value) }
    }
  }
  const ordered = new Set<DesignTokenInput>()
  const pending = new Set<string>()
  function visit(token: DesignTokenInput) {
    if (ordered.has(token)) return
    if (pending.has(token.name)) throw new BrandError(400, `Circular alias at ${token.name}`)
    pending.add(token.name)
    for (const value of [token.value, ...Object.values(token.themes ?? {})]) {
      const alias = aliasOf(value)
      if (!alias) continue
      const target = byName.get(alias)
      if (!target) throw new BrandError(400, `Missing alias target ${alias}`)
      visit(target)
    }
    pending.delete(token.name)
    ordered.add(token)
  }
  for (const token of byName.values()) visit(token)
  return [...ordered]
}

export function brandGuide(kit: BrandSnapshot, urls: Map<string, string>) {
  const { guidelines, components, logos, assets } = kit.content
  const sections = [`# ${kit.name} · v${kit.version}`, resolvedImages(guidelines, urls)]
  for (const [title, list] of [
    ['Logos', logos],
    ['Assets', assets],
  ] as const) {
    if (list.length)
      sections.push(`## ${title}\n` + list.map((file) => `- ${file.name} — ${urls.get(file.assetId)}`).join('\n'))
  }
  if (components.length) sections.push('## Components\n' + components.map((c) => '- ' + c.name).join('\n'))
  const markdown = sections.filter(Boolean).join('\n\n').replace(/\r\n/g, '\n').trim()
  if (markdown.length > MAX_GUIDELINE_CHARS)
    throw new BrandError(400, 'Shorten the kit’s guidelines or component examples')
  return markdown
}

function resolvedImages(text: string, urls: Map<string, string>) {
  return text.replace(/(?:https?:\/\/[^/\s"'()]+)?\/a\/([\w-]+)\.[\w]+/g, (_original, id: string) => {
    const url = urls.get(id)
    if (!url) throw new BrandError(400, 'List all referenced images in the kit’s logos or assets')
    return url
  })
}

export function brandComponents(content: BrandContent, urls: Map<string, string>) {
  const names = new Set<string>()
  return content.components.map(({ name, html }) => {
    if (names.has(name.toLowerCase()) || /["<>]/.test(name))
      throw new BrandError(400, `Invalid or repeated component “${name}”`)
    names.add(name.toLowerCase())
    if (newInlineData(html).length) throw new BrandError(400, 'Use uploaded images in components')
    const root = parseFragment(resolvedImages(html, urls))
    const css: string[] = []
    root.childNodes = root.childNodes.filter((node) => {
      if (!('tagName' in node) || node.tagName !== 'style') return true
      css.push(serialize(node))
      return false
    })
    if (!root.childNodes.some((node) => 'tagName' in node && node.tagName !== 'script'))
      throw new BrandError(400, `Component “${name}” needs an HTML element`)
    return { name, html: serialize(root), css: css.join('\n') }
  })
}
