import { useEffect, useState } from 'react'
import { ApiError, errorMessage } from '@/lib/api'
import { brandApi } from '@/lib/brands'
import { t, useT } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Field } from '@/components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

export type WorkspaceAssets = Awaited<ReturnType<typeof brandApi.assets>>
type Canvases = Awaited<ReturnType<typeof brandApi.canvases>>

export function brandError(error: unknown) {
  if (error instanceof ApiError && error.body.code === 'stale_review') return t('brands.artworkStale')
  return errorMessage(error, t('brands.error'))
}

// Only the current request may supply data, including after a workspace or canvas switch.
export function useBrandData<T>(load: () => Promise<T>) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ load: typeof load; attempt: number; data?: T; error?: string }>()
  useEffect(() => {
    let current = true
    load().then(
      (data) => {
        if (current) setResult({ load, attempt, data })
      },
      (error) => {
        if (current) setResult({ load, attempt, error: brandError(error) })
      },
    )
    return () => {
      current = false
    }
  }, [load, attempt])
  const latest = result?.load === load && result.attempt === attempt ? result : null
  return { data: latest?.data, error: latest?.error, retry: () => setAttempt((n) => n + 1) }
}

export function LoadError({ error, retry }: { error: string; retry: () => void }) {
  const t = useT()
  return (
    <Callout role="alert" tone="error" className="flex flex-wrap items-center justify-between gap-2 wrap-anywhere">
      {error}
      <Button onClick={retry} size="sm">
        {t('common.retry')}
      </Button>
    </Callout>
  )
}

export function CanvasSelect({
  canvases,
  value,
  onChange,
}: {
  canvases: ReturnType<typeof useBrandData<Canvases>>
  value: string
  onChange: (id: string) => void
}) {
  const t = useT()
  if (canvases.error) return <LoadError error={canvases.error} retry={canvases.retry} />
  const label = t('brands.chooseCanvas')
  return (
    <Field label={label} labelVariant="form" htmlFor="brand-canvas">
      <Select value={value} onValueChange={onChange} disabled={!canvases.data?.length}>
        <SelectTrigger id="brand-canvas" className="w-full phone:h-11">
          <SelectValue
            placeholder={!canvases.data ? t('common.loading') : canvases.data.length ? label : t('brands.noCanvases')}
          />
        </SelectTrigger>
        <SelectContent className="max-w-[calc(100vw-32px)]">
          {canvases.data?.map((item) => (
            <SelectItem key={item.id} value={item.id} className="wrap-anywhere phone:min-h-11">
              {item.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}
