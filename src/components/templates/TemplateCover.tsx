import { useState } from 'react'
import { Logo } from '@/components/Logo'
import { TileCover } from '@/components/ui/tile'

export function TemplateCover({ cover, pages }: { cover: string | null; pages?: string[] }) {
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
      ) : pages?.length ? (
        <div aria-hidden className="absolute inset-0 grid place-items-center overflow-hidden bg-paper-deep">
          <div className="absolute h-3/4 w-3/4 -rotate-6 rounded-control bg-(--graphite) shadow-ring" />
          <div className="relative flex h-3/4 w-3/4 rotate-2 flex-col justify-center gap-1 rounded-control bg-surface px-[6%] shadow-elevation-1 motion-safe:transition-transform motion-safe:group-hover:rotate-0">
            {pages.slice(0, 3).map((page, i) => (
              <div key={i} className="flex items-baseline gap-3 border-b border-line-soft py-1 last:border-none">
                <span className="font-mono text-caption text-ink-soft">{String(i + 1).padStart(2, '0')}</span>
                <span className="truncate text-copy font-medium tracking-tight">{page}</span>
              </div>
            ))}
          </div>
        </div>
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
