// The isolated renderer supplies a snapshot directly, never a login or a room.
import { createRoot } from 'react-dom/client'
import { PrototypePlayer } from './components/PrototypePlayer'
import { TooltipProvider } from './components/ui/tooltip'
import { useStore } from './lib/store'
import type { ClientCanvas } from '../shared/types'
import './styles.css'

window.open = () => null
Object.assign(window, {
  playSnapshot(canvas: ClientCanvas, startFrameId: string) {
    useStore.getState().setCanvas(canvas)
    createRoot(document.getElementById('root')!).render(
      <TooltipProvider>
        <PrototypePlayer startFrameId={startFrameId} onClose={() => {}} />
      </TooltipProvider>,
    )
  },
})
