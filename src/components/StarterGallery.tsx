import { useState } from 'react'
import { starterDesigns, type StarterDesign } from '../lib/starterDesigns'
import { useT } from '../lib/i18n'
import { Pressable } from './ui/pressable'
import { Modal, ModalTitle } from './ui/modal'
import { Segmented, SegmentedItem } from './ui/segmented'

interface GalleryProps {
  busy: boolean
  onChoose: (design: StarterDesign) => Promise<void>
  onClose?: () => void
}

function Starter({ palettes, busy, onChoose }: GalleryProps & { palettes: (typeof starterDesigns)[number] }) {
  const t = useT()
  const [picked, setPicked] = useState(false)
  const [current, setCurrent] = useState<string>(palettes[0].label)
  const { design } = palettes.find((palette) => palette.label === current) ?? palettes[0]
  return (
    <div className="relative min-w-0">
      <Pressable
        focus="ring"
        disabled={busy}
        onClick={async () => {
          setPicked(true)
          await onChoose(design)
          setPicked(false)
        }}
        className="group rounded-panel disabled:cursor-wait"
      >
        <span className="block aspect-[8/5] overflow-hidden rounded-panel shadow-ring transition-shadow group-hover:shadow-ring-hover">
          <iframe
            sandbox=""
            inert
            aria-hidden
            title={design.title}
            tabIndex={-1}
            srcDoc={design.html}
            className="pointer-events-none size-full border-0"
          />
        </span>
        <span className="flex min-h-12 flex-col gap-0.5 pt-3 pr-27 pl-0.5">
          <span className="text-lead/5 font-semibold tracking-tight">{design.title}</span>
          <span className="text-label text-ink-soft">{picked ? t('templates.creating') : t(design.label)}</span>
        </span>
      </Pressable>
      <Segmented
        aria-label={t('home.palette', { name: design.title })}
        disabled={busy}
        value={current}
        onValueChange={setCurrent}
        className="absolute right-0 bottom-0 gap-0 bg-transparent p-0"
      >
        {palettes.map(({ label, colors }) => (
          <SegmentedItem
            key={label}
            value={label}
            title={t(label)}
            aria-label={t(label)}
            className="group grid size-8 place-items-center rounded-full p-0 hover:bg-sub data-[state=on]:bg-transparent data-[state=on]:shadow-none pointer-coarse:h-10"
          >
            <span
              className="size-5 rounded-full shadow-ring outline-offset-2 group-data-[state=on]:outline-[1.5px] group-data-[state=on]:outline-ink"
              style={{ background: `linear-gradient(130deg,${colors[0]} 49%,${colors[1]} 51%)` }}
            />
          </SegmentedItem>
        ))}
      </Segmented>
    </div>
  )
}

export function StarterGallery({ busy, onChoose, onClose }: GalleryProps) {
  const t = useT()
  const gallery = (
    <div className="@container">
      <p className="mt-1 text-copy text-ink-soft">{t('home.starterHint')}</p>
      <div className="mt-5 grid gap-5 @min-[680px]:grid-cols-3">
        {starterDesigns.map((palettes) => (
          <Starter key={palettes[0].design.title} palettes={palettes} busy={busy} onChoose={onChoose} />
        ))}
      </div>
    </div>
  )
  if (onClose)
    return (
      <Modal size="xl" className="max-w-[min(1080px,calc(100vw-24px))] sm:p-7" showClose onClose={onClose}>
        <ModalTitle>{t('home.starters')}</ModalTitle>
        {gallery}
      </Modal>
    )
  return (
    <section className="mt-4 max-w-[1240px]">
      <h2 className="text-heading font-semibold tracking-tight">{t('home.starters')}</h2>
      {gallery}
    </section>
  )
}
