import { useState } from 'react'
import { Logo } from '@/components/Logo'
import { TileCover } from '@/components/ui/tile'

export function TemplateCover({ cover }: { cover: string | null }) {
  const [failedCover, setFailedCover] = useState<string>()
  return (
    <TileCover aspect="16/10" className="w-full [background:var(--sub)]">
      {cover && failedCover !== cover ? (
        <img
          src={cover}
          onError={() => setFailedCover(cover)}
          alt=""
          loading="lazy"
          className="absolute inset-0 size-full object-contain"
        />
      ) : (
        <div aria-hidden className="absolute inset-0 grid place-items-center bg-sub">
          <div className="absolute aspect-[5/3] w-1/2 -rotate-12 rounded-control bg-(--silver) shadow-ring" />
          <div className="grid aspect-[5/3] w-1/2 rotate-6 place-items-center rounded-control bg-(--graphite) text-(--silver) shadow-elevation-1 motion-safe:transition-transform motion-safe:group-hover:rotate-0 motion-safe:group-focus-within:rotate-0">
            <Logo className="w-1/4" />
          </div>
        </div>
      )}
    </TileCover>
  )
}
