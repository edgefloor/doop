import { faceWeights, familyKey, fontStack, libraryFamilies } from '../../shared/fonts'
import { WEB_FONTS, webFontByFamily, webFontFaces, webFontStack } from '../../shared/webFonts'
import { useCanvasFonts } from '../lib/customFonts'
import { DEVICE_FONTS } from '../lib/deviceFonts'
import { fontName, nearestFace, type Face } from '../lib/fontFaces'
import type { ElementInfo, StylePatch } from '../lib/frameBridge'
import { getLocale, useT, type Translate } from '../lib/i18n'
import { cn } from '../lib/utils'
import { Button } from './ui/button'
import { IconButton } from './ui/icon-button'
import { AlertIcon, ItalicIcon } from './ui/icons'

const defaultWeights = ['100', '200', '300', '400', '500', '600', '700', '800', '900']

function familyOptions(info: ElementInfo, custom: string[], t: Translate) {
  const current = familyKey(fontName(info.fontFamily))
  const seen = new Set<string>()
  const options: { value: string; label: string; group: string }[] = []
  function add(value: string, group: string, label = fontName(value)) {
    const key = familyKey(fontName(value))
    if (seen.has(key)) return
    seen.add(key)
    // Keep an authored stack intact, including its language-specific fallbacks.
    options.push({ value: key === current ? info.fontFamily : value, label, group })
  }
  for (const name of custom) add(fontStack(name), t('inspector.fontGroupCustom'), name)
  for (const value of info.fontFamilies) add(value, t('inspector.fontGroupFrame'))
  for (const font of WEB_FONTS) add(webFontStack(font), t('inspector.fontGroupWeb'))
  for (const font of DEVICE_FONTS) add(font.value, t('inspector.fontGroupDevice'), t(font.label))
  // A named family with no face or known source relies on the viewer's device.
  add(info.fontFamily, t('inspector.fontGroupDevice'))
  return options
}

/** The live document wins, even if a font has left the library or an
 *  author supplied just one variant of a roster family. */
export function useFontChoices(info: ElementInfo, mixedFamily = false, mixedStyle = false) {
  const t = useT()
  const library = useCanvasFonts((state) => state.fonts)
  if (!info.hasText) return { options: [], weights: [], missing: false }
  const family = familyKey(fontName(info.fontFamily))
  const uploaded = library.filter((face) => familyKey(face.family) === family)
  const hosted = webFontByFamily(family)
  let faces: readonly Face[] = info.fontFaces
  if (!faces.length) faces = uploaded.length ? uploaded : hosted ? webFontFaces(hosted) : []
  const matching = mixedStyle ? faces : faces.filter((face) => face.style === info.fontStyle)
  const weights = mixedFamily || !faces.length ? defaultWeights : faceWeights(matching)
  return {
    options: familyOptions(info, libraryFamilies(library), t),
    weights: [...new Set([...weights, info.fontWeight])].sort((a, b) => Number(a) - Number(b)),
    missing: !info.fontFaces.length && !!faces.length,
  }
}

type Edit = { info: ElementInfo; apply: (patch: StylePatch) => void; mobile?: boolean }

export function ItalicButton({ info, apply, mobile, mixed }: Edit & { mixed?: boolean }) {
  const t = useT()
  const on = !mixed && info.fontStyle !== 'normal'
  return (
    <IconButton
      aria-label={t('actions.italic')}
      aria-pressed={mixed ? 'mixed' : on}
      on={on}
      className={cn('bg-sub data-[on]:bg-ink data-[on]:text-paper', mobile ? 'size-11' : 'size-[26px]')}
      onClick={() => apply({ 'font-style': on ? 'normal' : 'italic' })}
    >
      <ItalicIcon size="rail" />
    </IconButton>
  )
}

function variantLabel(t: Translate, face: Face) {
  const style =
    face.style === 'italic' ? t('actions.italic') : face.style === 'normal' ? t('inspector.textNormal') : face.style
  return face.weight + ' ' + style
}

function rangeMessage(t: Translate, scripts: string[]) {
  if (!scripts.length || scripts.length > 3 || !Intl.DisplayNames || !Intl.ListFormat)
    return t('inspector.fontRangeOther')
  const locale = getLocale()
  const names = new Intl.DisplayNames(locale, { type: 'script' })
  const list = new Intl.ListFormat(locale).format(scripts.map((code) => names.of(code) ?? code))
  return t('inspector.fontRange', { scripts: list })
}

export function FontNotice({ info, apply, mobile, missing }: Edit & { missing: boolean }) {
  const t = useT()
  const { fontFamily, fontStyle, fontWeight, fontFaces, fontLoad, fontExcluded, textMixed } = info
  if (textMixed?.fontFamily || textMixed?.fontWeight || textMixed?.fontStyle) return null
  const family = fontName(fontFamily)
  const alternative = nearestFace(fontFaces, fontStyle, fontWeight)
  const patch: StylePatch = {}
  if (alternative && alternative.weight !== fontWeight) patch['font-weight'] = alternative.weight
  if (alternative && alternative.style !== fontStyle) patch['font-style'] = alternative.style
  const mismatch = Object.keys(patch).length > 0
  const message = missing
    ? t('inspector.fontNotSupplied', { family })
    : fontLoad === 'error'
      ? t('inspector.fontFailed', { family })
      : fontLoad === 'loading'
        ? t('inspector.fontLoading', { family })
        : mismatch
          ? t('inspector.fontUnavailable', { variant: variantLabel(t, { weight: fontWeight, style: fontStyle }) })
          : null
  if (!message && !fontExcluded) return null
  // A suggested fix must not silently detach a token.
  const bound =
    info.fontBindings?.some((key) => patch[key]) || Object.keys(patch).some((key) => info.inline[key]?.includes('var('))
  return (
    <div
      role="status"
      className={cn(
        'flex min-w-0 items-start gap-1.5 rounded-row bg-sub px-2 py-1.5 text-caption text-ink-soft',
        mobile ? 'text-label' : 'mt-1.5',
      )}
    >
      {fontLoad !== 'loading' && <AlertIcon size="rail" className="mt-px shrink-0" />}
      <div className="min-w-0 wrap-anywhere">
        {message && <p>{message}</p>}
        {fontExcluded && <p>{rangeMessage(t, fontExcluded)}</p>}
        {alternative && mismatch && !bound && !fontLoad && !info.fontVariantFailed && (
          <Button
            variant="link"
            size="inline"
            className={cn('text-brand', mobile && 'min-h-11 text-label')}
            onClick={() => apply(patch)}
          >
            {t('inspector.useVariant', { variant: variantLabel(t, alternative) })}
          </Button>
        )}
      </div>
    </div>
  )
}
