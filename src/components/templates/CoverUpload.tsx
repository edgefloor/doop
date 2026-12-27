import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { UploadIcon } from '@/components/ui/icons'
import { useT } from '@/lib/i18n'
import { TemplateCover } from './TemplateCover'

const formats = ['image/jpeg', 'image/png', 'image/webp']

// Decode locally and send only a small flattened raster without embedded metadata.
export async function readCover(file: Blob) {
  if (!formats.includes(file.type)) throw new Error()
  const image = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error()
    for (const bound of [800, 560, 360]) {
      const scale = Math.min(1, bound / Math.max(image.width, image.height))
      canvas.width = Math.max(1, Math.round(image.width * scale))
      canvas.height = Math.max(1, Math.round(image.height * scale))
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
      const result = canvas.toDataURL('image/jpeg', 0.8)
      if (result.startsWith('data:image/jpeg;base64,') && result.length <= 160_000) return result
    }
    throw new Error()
  } finally {
    image.close()
  }
}

export function CoverUpload({
  cover,
  onChange,
  busy,
  onBusy,
}: {
  cover: string | null
  onChange: (cover: string | null) => void
  busy: boolean
  onBusy: (busy: boolean) => void
}) {
  const t = useT()
  const fileInput = useRef<HTMLInputElement>(null)
  const [failed, setFailed] = useState(false)

  async function upload(file: File) {
    onBusy(true)
    setFailed(false)
    try {
      onChange(await readCover(file))
    } catch {
      setFailed(true)
    } finally {
      onBusy(false)
    }
  }

  return (
    <div>
      <div className="flex items-center gap-3">
        <div className="w-24 shrink-0 overflow-hidden rounded-control shadow-ring">
          <TemplateCover cover={cover} />
        </div>
        <Input
          ref={fileInput}
          hidden
          type="file"
          accept={formats.join(',')}
          aria-label={t('templates.upload')}
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) void upload(file)
          }}
        />
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button className="min-h-9 whitespace-normal" disabled={busy} onClick={() => fileInput.current?.click()}>
            <UploadIcon />
            {busy ? t('common.loading') : t('templates.upload')}
          </Button>
          {cover && (
            <Button
              size="inline"
              variant="link"
              disabled={busy}
              onClick={() => {
                setFailed(false)
                onChange(null)
              }}
            >
              {t('templates.removeCover')}
            </Button>
          )}
        </div>
      </div>
      {failed && (
        <p role="alert" className="mt-2 text-body text-accent-ink">
          {t('templates.uploadFailed')}
        </p>
      )}
    </div>
  )
}
