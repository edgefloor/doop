import { and, eq, isNull, or } from 'drizzle-orm'
import type { CatalogMember } from '../catalog.ts'
import { brandVersions as kits } from './schema.ts'

export function visible({ userId, workspaceId }: CatalogMember) {
  const workspace = workspaceId === null ? isNull(kits.workspaceId) : eq(kits.workspaceId, workspaceId)
  return or(
    eq(kits.visibility, 'platform'),
    and(workspace, eq(kits.visibility, 'personal'), eq(kits.ownerId, userId)),
    workspaceId ? and(workspace, eq(kits.visibility, 'organization')) : undefined,
  )
}
