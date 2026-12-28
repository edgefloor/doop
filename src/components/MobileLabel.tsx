import { useState } from 'react'
import type { Frame } from '../../shared/types'
import { TONDO_ATTR } from '../../shared/tondoAttrs'
import { useT } from '../lib/i18n'
import { replaceLayerHtml } from '../lib/layerEdits'
import { readDocument } from '../lib/layers'
import { frameHtmlReady } from '../lib/pages'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { IconButton } from './ui/icon-button'
import { TextIcon, XIcon } from './ui/icons'
import { Input } from './ui/input'

/** Only a plain, single-line label. Never flatten rich runs, line breaks,
 * slots or the editable document in a script-driven frame. */
export function MobileLabel({ frame, selector }: { frame: Frame; selector: string }) {
  const t = useT()
  const [draft, setDraft] = useState<{ before: string; value: string } | null>(null)
  const doc = readDocument(frame.html)
  const matches = doc.querySelectorAll(selector)
  const el = matches.length === 1 ? matches[0] : null
  if (
    !el ||
    el.childNodes.length !== 1 ||
    !(el.firstChild instanceof Text) ||
    !el.matches(
      'a,b,button,caption,code,div,em,figcaption,h1,h2,h3,h4,h5,h6,i,label,li,p,small,span,strong,td,th,time',
    ) ||
    el.closest(`[${TONDO_ATTR.instance}], [${TONDO_ATTR.lostUse}]`) ||
    doc.scripts.length
  )
    return null
  const label = el.firstChild.data
  if (/[\r\n]/.test(label)) return null
  const stale = draft && draft.before !== el.outerHTML
  function save() {
    if (!el || !draft) return
    if (!draft.value.trim() || draft.value === label) return setDraft(null)
    const state = useStore.getState()
    const live = state.canvas?.frames.find((f) => f.id === frame.id)
    if (
      !canEditOpenCanvas(state) ||
      state.selectedElement?.frameId !== frame.id ||
      state.selectedElement.selector !== selector
    )
      return
    if (
      !live ||
      live.html !== frame.html ||
      live.hidden ||
      live.locked ||
      !frameHtmlReady(state, frame.id) ||
      state.streams[frame.id] ||
      stale
    ) {
      state.pushNotice(t('canvas.textChanged'))
      return
    }
    const copy = el.cloneNode(false) as Element
    copy.textContent = draft.value
    if (replaceLayerHtml(live, selector, copy.outerHTML)) setDraft(null)
    else state.pushNotice(t('inspector.layerNotEditable'))
  }
  return (
    <div className="flex items-center gap-1">
      <label className="flex min-w-0 flex-1 items-center gap-2 rounded-control bg-sub px-3 focus-within:bg-surface focus-within:shadow-elevation-1-focus">
        <TextIcon className="shrink-0" />
        <Input
          variant="bare"
          inputSize="lg"
          aria-label={t('canvas.editText')}
          value={draft?.value ?? label}
          enterKeyHint="done"
          onChange={(e) =>
            setDraft(e.target.value === label ? null : { before: draft?.before ?? el.outerHTML, value: e.target.value })
          }
          onBlur={save}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') {
              e.stopPropagation()
              setDraft(null)
            }
            if (e.key === 'Enter') {
              e.preventDefault()
              e.currentTarget.blur()
            }
          }}
        />
      </label>
      {stale && (
        <IconButton
          className="size-11"
          aria-label={t('common.cancel')}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setDraft(null)}
        >
          <XIcon />
        </IconButton>
      )}
    </div>
  )
}
