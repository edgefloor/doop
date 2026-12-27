import { useRef, useState, type ReactNode } from 'react'
import { brandApi } from '@/lib/brands'
import { useT } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Card, CardTitle } from '@/components/ui/card'
import { ChoiceList, ChoiceRow } from '@/components/ui/choice-list'
import { IconButton } from '@/components/ui/icon-button'
import { ComponentIcon, ImageIcon, PlusIcon, TextIcon, UploadIcon, XIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { Modal, ModalTitle } from '@/components/ui/modal'
import { ColorSwatch } from '@/components/ui/property-field'
import { SearchField } from '@/components/ui/search-field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import type { BrandContent, BrandToken } from '../../../shared/brands'
import type { ResourceVersion } from '../../../shared/tondoResources'
import { normalizeTokenName } from '../../../shared/designTokens'
import { brandError, LoadError, useBrandData, type WorkspaceAssets } from './BrandControls'

function replaceAt<T>(items: T[], index: number, value: T) {
  return items.map((item, i) => (index === i ? value : item))
}

function Section({
  title,
  onAdd,
  extra,
  children,
}: {
  title: string
  onAdd?: () => void
  extra?: ReactNode
  children?: ReactNode
}) {
  const t = useT()
  return (
    <Card className="space-y-3 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>{title}</CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          {extra}
          {onAdd && (
            <Button
              onClick={onAdd}
              size="sm"
              className="phone:min-h-11"
              aria-label={t('brands.addNamed', { name: title })}
            >
              <PlusIcon />
              {t('brands.add')}
            </Button>
          )}
        </div>
      </div>
      {children}
    </Card>
  )
}

function Remove({ name, onRemove }: { name: string; onRemove: () => void }) {
  const t = useT()
  return (
    <IconButton className="phone:size-11" variant="danger" aria-label={t('brands.remove', { name })} onClick={onRemove}>
      <XIcon />
    </IconButton>
  )
}

const examples = {
  colors: ['--color-primary', 'rgb(25 80 220)'],
  typography: ['--font-body', 'Inter, sans-serif'],
  spacing: ['--space-md', '16px'],
}

function TokenRows({
  group,
  tokens,
  palette,
  onChange,
}: {
  group: keyof typeof examples
  tokens: BrandToken[]
  palette?: BrandToken[]
  onChange: (tokens: BrandToken[]) => void
}) {
  const t = useT()
  return tokens.map((token, index) => {
    const update = (patch: Partial<BrandToken>) => onChange(replaceAt(tokens, index, { ...token, ...patch }))
    return (
      <div key={index} className="flex min-w-0 items-center gap-2">
        {group === 'colors' && (
          <ColorSwatch
            className="size-9 rounded-control phone:size-11"
            value={token.value}
            label={t('brands.color')}
            sideOffset={6}
            onCommit={(value) => update({ value })}
          />
        )}
        <div className="grid min-w-0 flex-1 gap-2 xs:grid-cols-2">
          {palette ? (
            <Select value={normalizeTokenName(token.name)} onValueChange={(name) => update({ name })}>
              <SelectTrigger aria-label={t('brands.tokenName')}>
                <SelectValue placeholder={t('brands.tokenName')} />
              </SelectTrigger>
              <SelectContent>
                {palette
                  .filter((item) => item.name.trim())
                  .map((item, i) => (
                    <SelectItem
                      key={i}
                      value={normalizeTokenName(item.name)}
                      disabled={tokens.some(
                        (other) => other !== token && normalizeTokenName(other.name) === normalizeTokenName(item.name),
                      )}
                    >
                      {item.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          ) : (
            <Input
              variant="mono"
              aria-label={t('brands.tokenName')}
              placeholder={examples[group][0]}
              value={token.name}
              required
              maxLength={128}
              autoCapitalize="none"
              spellCheck={false}
              onChange={(event) => update({ name: event.target.value })}
            />
          )}
          <Input
            variant="mono"
            aria-label={t('brands.value')}
            placeholder={examples[group][1]}
            value={token.value}
            required
            maxLength={512}
            autoCapitalize="none"
            spellCheck={false}
            onChange={(event) => update({ value: event.target.value })}
          />
        </div>
        <Remove
          name={token.name || t(`brands.${group}`)}
          onRemove={() => onChange(tokens.filter((_, position) => position !== index))}
        />
      </div>
    )
  })
}

type Picker = 'logos' | 'assets' | 'typography' | 'components'

export function BrandFields({
  content,
  assets,
  base,
  onUpload,
  onChange,
}: {
  content: BrandContent
  assets: WorkspaceAssets
  base?: ResourceVersion
  onUpload: (asset: WorkspaceAssets[number]) => void
  onChange: (content: BrandContent) => void
}) {
  const t = useT()
  const library = useBrandData(brandApi.library)
  const [picker, setPicker] = useState<Picker>()
  const fileInput = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [search, setSearch] = useState('')
  const { colors, variants, components, typography } = content
  function patch(changes: Partial<BrandContent>) {
    onChange({ ...content, ...changes })
  }
  function closePicker() {
    setPicker(undefined)
    setSearch('')
    setUploadError('')
  }

  function pickAsset(group: 'logos' | 'assets', asset: WorkspaceAssets[number]) {
    patch({ [group]: [...content[group], { assetId: asset.id, name: asset.name.slice(0, 80) }] })
  }

  async function upload(file: File) {
    if (uploading || (picker !== 'logos' && picker !== 'assets')) return
    setUploading(true)
    setUploadError('')
    try {
      const asset = await brandApi.upload(file)
      onUpload(asset)
      pickAsset(picker, asset)
      closePicker()
    } catch (error) {
      setUploadError(brandError(error))
    } finally {
      setUploading(false)
    }
  }

  function changePalette(next: BrandToken[]) {
    // Keep overrides bound when a base color is renamed.
    if (next.length !== colors.length) return patch({ colors: next })
    const renamed = colors.findIndex((color, i) => color.name !== next[i]?.name)
    if (renamed < 0) return patch({ colors: next })
    const previous = normalizeTokenName(colors[renamed]?.name)
    patch({
      colors: next,
      variants: variants.map((variant) => ({
        ...variant,
        colors: variant.colors.map((color) =>
          normalizeTokenName(color.name) === previous ? { ...color, name: next[renamed]!.name } : color,
        ),
      })),
    })
  }
  const options =
    picker === 'typography'
      ? library.data?.fonts.map((font, i) => ({
          name: font,
          description: '',
          icon: <TextIcon />,
          pick: () => patch({ typography: [...typography, { name: '', value: font }] }),
          key: i,
        }))
      : picker === 'components'
        ? library.data?.components.map(({ name, html, library }, i) => ({
            name,
            description: library,
            icon: <ComponentIcon />,
            pick: () => patch({ components: [...components, { name, html }] }),
            key: i,
          }))
        : picker &&
          assets.map((asset) => ({
            name: asset.name,
            description: '',
            icon: <img loading="lazy" src={asset.url} className="size-11 rounded-row bg-sub object-contain" alt="" />,
            pick: () => pickAsset(picker, asset),
            key: asset.id,
          }))
  const results = options?.filter((item) =>
    (item.name + ' ' + item.description).toLowerCase().includes(search.trim().toLowerCase()),
  )
  const emptyToken = { name: '', value: '' }
  return (
    <>
      {(['logos', 'assets'] as const).map((group) => (
        <Section key={group} title={t(`brands.${group}`)} onAdd={() => setPicker(group)}>
          {content[group].map((item, i) => {
            const image =
              assets.find((asset) => asset.id === item.assetId)?.url ?? (base && brandApi.assetUrl(base, item.assetId))
            return (
              <div key={i} className="flex items-center gap-3">
                <div className="grid size-12 flex-none place-items-center overflow-hidden rounded-row bg-sub">
                  {image ? <img src={image} className="size-12 object-contain" alt={item.name} /> : <ImageIcon />}
                </div>
                <Input
                  required
                  maxLength={80}
                  aria-label={t('brands.assetName')}
                  value={item.name}
                  onChange={(event) =>
                    patch({ [group]: replaceAt(content[group], i, { ...item, name: event.target.value }) })
                  }
                />
                <Remove
                  name={item.name}
                  onRemove={() => patch({ [group]: content[group].filter((_, position) => position !== i) })}
                />
              </div>
            )
          })}
        </Section>
      ))}
      <Section title={t('brands.colors')} onAdd={() => patch({ colors: [...colors, emptyToken] })}>
        <TokenRows group="colors" tokens={colors} onChange={changePalette} />
      </Section>
      <Section title={t('brands.variants')} onAdd={() => patch({ variants: [...variants, { name: '', colors: [] }] })}>
        {variants.map((variant, i) => {
          const update = (values: BrandToken[]) =>
            patch({ variants: replaceAt(variants, i, { ...variant, colors: values }) })
          const next = colors.find(
            (color) =>
              color.name.trim() &&
              !variant.colors.some((item) => normalizeTokenName(item.name) === normalizeTokenName(color.name)),
          )
          return (
            <div key={i} className="space-y-3 border-t border-line-soft pt-3">
              <div className="flex items-center gap-2">
                <Input
                  required
                  maxLength={32}
                  placeholder={t('brands.variantName')}
                  aria-label={t('brands.variantName')}
                  value={variant.name}
                  onChange={(event) =>
                    patch({ variants: replaceAt(variants, i, { ...variant, name: event.target.value }) })
                  }
                />
                <Remove
                  name={variant.name || t('brands.variants')}
                  onRemove={() => patch({ variants: variants.filter((_, position) => position !== i) })}
                />
              </div>
              <TokenRows group="colors" tokens={variant.colors} palette={colors} onChange={update} />
              {!variant.colors.length && <p className="text-body text-ink-soft">{t('brands.variantHint')}</p>}
              <Button size="sm" disabled={!next} onClick={() => next && update([...variant.colors, next])}>
                <PlusIcon />
                {t('brands.addColor')}
              </Button>
            </div>
          )
        })}
      </Section>
      {(['typography', 'spacing'] as const).map((group) => (
        <Section
          key={group}
          title={t(`brands.${group}`)}
          onAdd={() => patch({ [group]: [...content[group], emptyToken] })}
          extra={
            group === 'typography' &&
            !!library.data?.fonts.length && (
              <Button size="sm" variant="bare" onClick={() => setPicker(group)}>
                {t('brands.fonts')}
              </Button>
            )
          }
        >
          <TokenRows group={group} tokens={content[group]} onChange={(tokens) => patch({ [group]: tokens })} />
        </Section>
      ))}
      <Section
        title={t('brands.components')}
        onAdd={() => patch({ components: [...components, { name: '', html: '' }] })}
        extra={
          !!library.data?.components.length && (
            <Button size="sm" variant="bare" onClick={() => setPicker('components')}>
              {t('brands.library')}
            </Button>
          )
        }
      >
        {components.map((item, i) => (
          <div key={i} className="space-y-2">
            <div className="flex items-center gap-2">
              <Input
                required
                maxLength={80}
                placeholder={t('brands.componentName')}
                aria-label={t('brands.componentName')}
                value={item.name}
                onChange={(event) =>
                  patch({ components: replaceAt(components, i, { ...item, name: event.target.value }) })
                }
              />
              <Remove
                name={item.name || t('brands.components')}
                onRemove={() => patch({ components: components.filter((_, position) => position !== i) })}
              />
            </div>
            <Textarea
              required
              variant="well"
              className="resize-y font-mono"
              autoCapitalize="none"
              spellCheck={false}
              rows={4}
              aria-label={t('brands.html')}
              placeholder={t('brands.html')}
              value={item.html}
              onChange={(event) =>
                patch({ components: replaceAt(components, i, { ...item, html: event.target.value }) })
              }
            />
          </div>
        ))}
      </Section>
      {library.error && <LoadError error={library.error} retry={library.retry} />}
      <Section title={t('brands.guidelines')}>
        <Textarea
          className="resize-y"
          rows={6}
          variant="well"
          aria-label={t('brands.guidelines')}
          placeholder={t('brands.guidelinesHint')}
          value={content.guidelines}
          onChange={(event) => patch({ guidelines: event.target.value })}
        />
      </Section>
      {picker && (
        <Modal
          showClose={!uploading}
          onClose={() => {
            if (!uploading) closePicker()
          }}
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <ModalTitle>
            {picker === 'typography'
              ? t('brands.fonts')
              : picker === 'components'
                ? t('brands.library')
                : t('brands.pickAsset')}
          </ModalTitle>
          {(picker === 'logos' || picker === 'assets') && (
            <>
              <Input
                ref={fileInput}
                hidden
                disabled={uploading}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml"
                aria-label={t('brands.upload')}
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file) void upload(file)
                }}
              />
              <Button className="mt-4 phone:min-h-11" disabled={uploading} onClick={() => fileInput.current?.click()}>
                <UploadIcon />
                {uploading ? t('brands.uploading') : t('brands.upload')}
              </Button>
              {uploadError && (
                <Callout role="alert" tone="error" className="mt-3 wrap-anywhere">
                  {uploadError}
                </Callout>
              )}
            </>
          )}
          <SearchField
            disabled={uploading}
            className="my-4 h-10"
            aria-label={t('brands.searchAssets')}
            placeholder={t('brands.searchAssets')}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {results?.length ? (
            <ChoiceList>
              {results.map((item) => (
                <ChoiceRow
                  key={item.key}
                  disabled={uploading}
                  icon={item.icon}
                  title={item.name}
                  description={item.description}
                  onClick={() => {
                    item.pick()
                    closePicker()
                  }}
                />
              ))}
            </ChoiceList>
          ) : (
            <p className="text-copy text-ink-soft">{options?.length ? t('brands.noResults') : t('brands.noAssets')}</p>
          )}
        </Modal>
      )}
    </>
  )
}
