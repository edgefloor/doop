import { agentDisplayName } from '../../shared/agents'
import type { ElementComment } from '../../shared/types'

export { agentDisplayName, roleDisplayName, roleHandle } from '../../shared/agents'

export function peerDisplayName(peer: { kind: string; name: string }) {
  return peer.kind === 'agent' ? agentDisplayName(peer.name) : peer.name
}

export function commentAuthor(comment: ElementComment) {
  return comment.authorKind === 'agent' ? agentDisplayName(comment.from) : comment.from
}
