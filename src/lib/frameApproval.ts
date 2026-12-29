import type { Frame } from '../../shared/types'
import { DEFAULT_FRAME_STATUSES, isSignOff, type FrameStatus } from '../../shared/frameStatuses'
import { api, errorMessage } from './api'
import { editorSession } from './editorSession'
import { t } from './i18n'
import { beginMutation } from './editorMutation'
import { useStore } from './store'
import { useFrameSaves } from './frameSaves'

/** The open canvas's frame statuses: its workspace's, or the defaults. */
export function useFrameStatuses(): readonly FrameStatus[] {
  return useStore((s) => s.canvas?.frameStatuses) ?? DEFAULT_FRAME_STATUSES
}

/** Move frames to a status. Waits for server confirmation: a sign-off must
 *  never appear to succeed offline, and a frame with changes still saving or
 *  streaming is never signed off. */
export function setFramesStatus(frames: Frame[], status: FrameStatus): Promise<void> {
  const mutation = beginMutation(frames[0]?.canvasId)
  return mutation.track(saveBatch())

  async function saveBatch() {
    let saved = 0
    let failure: string | undefined
    for (const frame of frames) {
      if (!mutation.current()) return
      if (isSignOff(status.category)) {
        if (useFrameSaves.getState().pending[frame.id] || useStore.getState().streams[frame.id]) {
          failure = t('stage.approvalWait')
          continue
        }
        // A failed save releases the pending counter but retains the local draft.
        if (editorSession().htmlDrafts.getState()[frame.id]?.state === 'dirty') {
          failure = t('stage.approvalUnsaved')
          continue
        }
      }
      try {
        const updated = await api.setFrameStatus(frame.id, status.id, frame.updatedAt)
        if (!mutation.current()) return
        useStore.getState().applyFrameStatus(updated)
        saved++
      } catch (err) {
        failure = errorMessage(err, 'Couldn’t update the status. Please try again.')
      }
    }
    if (failure && mutation.current()) {
      const prefix = saved ? `${saved} of ${frames.length} screens updated. ` : ''
      useStore.getState().pushNotice(prefix + failure)
    }
  }
}
