import type { CardScope } from '../../shared/types'
import { copyCanvasPrompt } from '../lib/canvasPrompt'
import { useT } from '../lib/i18n'
import { askOrbit, orbitHandoff } from '../lib/orbitContext'
import { useStore } from '../lib/store'
import { ContextMenuItem } from './ui/context-menu'

export function OrbitMenuItems({
  canvasId,
  scope,
  readOnly,
}: {
  canvasId: string
  scope: CardScope
  readOnly: boolean
}) {
  const t = useT()
  function copy() {
    const context = orbitHandoff(canvasId, scope)
    if (context) void copyCanvasPrompt(canvasId, [], useStore.getState().pushNotice, context)
  }
  return (
    <>
      {!readOnly && (
        <ContextMenuItem onSelect={() => askOrbit(canvasId, scope)}>{t('panels.promptAria')}</ContextMenuItem>
      )}
      <ContextMenuItem onSelect={copy}>{t('connect.copyPrompt')}</ContextMenuItem>
    </>
  )
}
