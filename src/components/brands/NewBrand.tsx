import { useRef, useState } from 'react'
import { brandApi } from '@/lib/brands'
import { useT } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { CheckboxCard } from '@/components/ui/checkbox'
import { ChoiceList, ChoiceRow } from '@/components/ui/choice-list'
import { Field } from '@/components/ui/field'
import { FrameIcon, PaletteIcon, WebIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { Modal, ModalActions, ModalLede, ModalTitle } from '@/components/ui/modal'
import type { BrandSave } from '../../../shared/brands'
import { brandError, CanvasSelect, useBrandData } from './BrandControls'

export function NewBrand({
  extract,
  onDraft,
  onClose,
}: {
  extract: string
  onDraft: (draft: BrandSave) => void
  onClose: () => void
}) {
  const t = useT()
  const [source, setSource] = useState<'canvas' | 'website' | null>(extract ? 'canvas' : null)
  const [canvasId, setCanvasId] = useState(extract)
  const [url, setUrl] = useState('')
  const [authorized, setAuthorized] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const closed = useRef(false)
  const canvases = useBrandData(brandApi.canvases)
  const canvas = canvases.data?.find((item) => item.id === canvasId)
  const valid = source === 'canvas' ? !!canvas : authorized && /^https?:\/\//i.test(url.trim())

  async function preview() {
    if (!source || !valid || busy) return
    setBusy(true)
    setError('')
    try {
      const content =
        source === 'website' ? await brandApi.website(url.trim(), authorized) : await brandApi.extract(canvasId)
      const name = source === 'website' ? new URL(url.trim()).hostname : (canvas?.name ?? '')
      if (!closed.current) onDraft({ name: name.slice(0, 80), content, visibility: 'personal' })
    } catch (e) {
      setError(brandError(e))
      setBusy(false)
    }
  }

  return (
    <Modal
      onClose={() => {
        closed.current = true
        onClose()
      }}
      onOpenAutoFocus={(event) => event.preventDefault()}
    >
      <ModalTitle>{source ? t(`brands.${source}`) : t('brands.newKit')}</ModalTitle>
      <ModalLede>{t('brands.sourceHint')}</ModalLede>
      {!source ? (
        <ChoiceList className="mt-5">
          <ChoiceRow
            icon={<PaletteIcon size={20} />}
            title={t('brands.manual')}
            onClick={() =>
              onDraft({
                name: '',
                visibility: 'personal',
                content: {
                  logos: [],
                  assets: [],
                  colors: [],
                  variants: [],
                  typography: [],
                  spacing: [],
                  components: [],
                  guidelines: '',
                },
              })
            }
          />
          <ChoiceRow icon={<FrameIcon size={20} />} title={t('brands.canvas')} onClick={() => setSource('canvas')} />
          <ChoiceRow icon={<WebIcon size={20} />} title={t('brands.website')} onClick={() => setSource('website')} />
        </ChoiceList>
      ) : (
        <form
          className="mt-5"
          onSubmit={(event) => {
            event.preventDefault()
            void preview()
          }}
        >
          <fieldset disabled={busy} className="min-w-0">
            {source === 'website' ? (
              <>
                <Field label={t('brands.url')} labelVariant="form" htmlFor="brand-source">
                  <Input
                    variant="well"
                    type="url"
                    required
                    id="brand-source"
                    autoCapitalize="none"
                    autoCorrect="off"
                    placeholder="https://"
                    value={url}
                    onChange={(event) => {
                      setUrl(event.target.value)
                      setAuthorized(false)
                    }}
                  />
                </Field>
                <CheckboxCard checked={authorized} onChange={setAuthorized} title={t('brands.authorized')} />
              </>
            ) : (
              <CanvasSelect canvases={canvases} value={canvas?.id ?? ''} onChange={setCanvasId} />
            )}
            {error && (
              <Callout className="mt-4" role="alert" tone="error">
                {error}
              </Callout>
            )}
            <ModalActions className="phone:[&>*]:min-h-11">
              <Button
                onClick={() => {
                  setSource(null)
                  setError('')
                }}
              >
                {t('common.back')}
              </Button>
              <Button type="submit" variant="primary" disabled={!valid || busy}>
                {busy ? t('common.loading') : t('brands.preview')}
              </Button>
            </ModalActions>
          </fieldset>
        </form>
      )}
    </Modal>
  )
}
