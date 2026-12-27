import { eq } from 'drizzle-orm'
import { isAdmin } from '../../access.ts'
import { db } from '../../db/index.ts'
import { user } from '../../db/auth-schema.ts'
import { env } from '../../env.ts'
import { isWorkspaceMember, mayPublishLibrary } from '../../workspaces.ts'
import type { CatalogMember } from '../catalog.ts'
import { scope } from '../membership.ts'
import { BrandError } from './errors.ts'

/** In hosted mode both HTTP sessions and MCP credentials have an authoritative
 * organization. A stale browser tab must never write to a newly selected one. */
export function brandMember(userId: string | undefined, requested?: string): CatalogMember {
  if (!userId) throw new BrandError(401, 'Sign in to use brand kits.')
  const session = scope.getStore()
  if (env.TONDO_HOSTED && (!session || session.userId !== userId || (requested && requested !== session.workspaceId)))
    throw new BrandError(403, 'Select the correct organization to use this kit.')
  const workspaceId = env.TONDO_HOSTED ? session!.workspaceId : (requested ?? null)
  if (workspaceId && !isWorkspaceMember(workspaceId, userId)) throw new BrandError(403, 'Workspace access required.')
  return { userId, workspaceId }
}

export async function brandPermissions({ userId, workspaceId }: CatalogMember) {
  const [account] = await db.select({ role: user.role }).from(user).where(eq(user.id, userId))
  return {
    organization: !!workspaceId && isWorkspaceMember(workspaceId, userId) && mayPublishLibrary(workspaceId, userId),
    platform: isAdmin(account),
  }
}
