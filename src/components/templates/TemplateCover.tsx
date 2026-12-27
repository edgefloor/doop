import { Logo } from '@/components/Logo'
import { TileCover } from '@/components/ui/tile'

export function TemplateCover({ cover }: { cover: string | null }) {
  return (
    <TileCover aspect="16/10" className="w-full">
      {cover ? (
        <img src={cover} alt="" loading="lazy" className="absolute inset-0 size-full object-contain" />
      ) : (
        <div aria-hidden className="absolute inset-0 grid place-items-center bg-(--silver)">
          <div className="absolute aspect-[5/3] w-1/2 -rotate-12 rounded-control bg-white shadow-ring" />
          <div className="grid aspect-[5/3] w-1/2 rotate-6 place-items-center rounded-control bg-(--graphite) text-(--silver) shadow-float transition-transform motion-safe:group-hover:rotate-0">
            <Logo className="w-1/4" />
          </div>
        </div>
      )}
    </TileCover>
  )
}
