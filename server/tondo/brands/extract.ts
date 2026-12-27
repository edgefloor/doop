import type { BrandContent } from '../../../shared/brands.ts'
import { activeComponents } from '../../../shared/components.ts'
import { stripTondoTickets, mapTondoAssets } from '../../../shared/tondoAssets.ts'
import { env } from '../../env.ts'
import { store } from '../../store.ts'
import type { CatalogMember } from '../catalog.ts'
import { readableImages } from './assets.ts'
import { checkMember, checkCanvas } from './catalog.ts'
import { BrandError } from './errors.ts'
import { websiteProposal } from './website.ts'

export async function extract(member: CatalogMember, canvasId: string): Promise<BrandContent> {
  await checkMember(member)
  await checkCanvas(member, canvasId, false)
  return store.withCanvas(canvasId, async (canvas) => {
    if (!canvas) throw new BrandError(404, 'Canvas unavailable')
    const tokens = store.getTokens(canvasId)
    const colors = tokens.filter((t) => t.type === 'color')
    const result: BrandContent = {
      colors: colors.map(({ name, value }) => ({ name, value })),
      typography: [],
      spacing: [],
      logos: [],
      assets: [],
      variants: store
        .getTokenThemes(canvasId)
        .map((name) => ({
          name,
          colors: colors.flatMap((t) => (t.themes?.[name] ? [{ name: t.name, value: t.themes[name] }] : [])),
        }))
        .filter((v) => v.colors.length),
      guidelines: stripTondoTickets(
        store
          .getGuidelines(canvasId)
          .map((doc) => doc.markdown)
          .join('\n\n'),
      ),
      components: activeComponents(canvas.components)
        .slice(0, 50)
        .map((c) => ({
          name: c.name,
          html: stripTondoTickets((c.rawCss ? '<style>' + c.rawCss + '</style>\n' : '') + c.template),
        })),
    }
    for (const { name, type, value } of tokens) {
      if (type === 'color') continue
      const group = ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing'].includes(type)
        ? 'typography'
        : 'spacing'
      // Custom names alone cannot tell a radius from a gutter, or text size
      // from line height. Retain the native type on extracted tokens.
      const extracted = { name, value, type }
      result[group].push(extracted)
    }
    const ids = new Map<string, string>()
    function collect(text: string, name: string) {
      mapTondoAssets(text, env.BETTER_AUTH_URL, (id, path) => {
        if (ids.size < 100 && !ids.has(id)) ids.set(id, name.slice(0, 80))
        return path
      })
    }
    for (const component of result.components) collect(component.html, component.name)
    collect(result.guidelines, 'Guide image')
    let sample = ''
    for (const frame of canvas.frames) {
      const html = stripTondoTickets(frame.html)
      collect(html, frame.name)
      if (sample.length < 500_000) sample += html.slice(0, 500_000 - sample.length)
    }
    for (const { id } of await readableImages(member, [...ids.keys()])) {
      const name = ids.get(id) || 'Image'
      const group = /logo|wordmark|logotype/i.test(name) && result.logos.length < 32 ? result.logos : result.assets
      group.push({ assetId: id, name })
    }
    // A hand-authored canvas may have CSS without any named tokens yet.
    if (sample && !tokens.length) {
      try {
        const { colors, typography, spacing } = websiteProposal(sample)
        Object.assign(result, { colors, typography, spacing })
      } catch (error) {
        if (!(error instanceof BrandError) || error.status !== 422) throw error
      }
    }
    return result
  })
}
