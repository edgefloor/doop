import { useState } from 'react'
import { starterDesigns, type StarterDesign } from '../lib/starterDesigns'
import { useT } from '../lib/i18n'
import { Pressable } from './ui/pressable'
import { ArrowRightIcon } from './ui/icons'
import { Modal, ModalTitle } from './ui/modal'

export function StarterGallery({
  busy,
  onChoose,
  onClose,
}: {
  busy: boolean
  onChoose: (design: StarterDesign) => Promise<void>
  onClose?: () => void
}) {
  const t = useT()
  const [picked, setPicked] = useState<StarterDesign>()
  const gallery = (
    <>
      <p className="mt-1 text-copy text-ink-soft">{t('home.starterHint')}</p>
      <div className="mt-5 grid gap-5 sm:grid-cols-3">
        {starterDesigns.map((design) => (
          <Pressable
            key={design.title}
            focus="ring"
            disabled={busy}
            onClick={async () => {
              setPicked(design)
              await onChoose(design)
              setPicked(undefined)
            }}
            className="group min-w-0 rounded-panel disabled:cursor-wait"
          >
            <span className="block aspect-[8/5] overflow-hidden rounded-panel shadow-ring transition-shadow group-hover:shadow-ring-hover">
              <iframe
                sandbox=""
                inert
                aria-hidden
                title={design.title}
                tabIndex={-1}
                srcDoc={design.html}
                className="pointer-events-none size-full border-0 motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:scale-[1.035]"
              />
            </span>
            <span className="flex items-center gap-2 px-0.5 pt-3">
              <span className="flex-1 text-lead font-medium tracking-tight">{design.title}</span>
              <span className="text-label text-ink-soft">
                {picked === design ? t('templates.creating') : t(design.label)}
              </span>
              <ArrowRightIcon className="shrink-0 text-ink-soft" />
            </span>
          </Pressable>
        ))}
      </div>
    </>
  )
  if (onClose)
    return (
      <Modal size="xl" showClose onClose={onClose}>
        <ModalTitle>{t('home.starters')}</ModalTitle>
        {gallery}
      </Modal>
    )
  return (
    <section className="mt-7 max-w-[1240px]">
      <h2 className="text-heading font-semibold tracking-tight">{t('home.starters')}</h2>
      {gallery}
    </section>
  )
}
