import { and, eq, isNull } from 'drizzle-orm'
import type { OrbitInstructions } from '../../shared/orbitContext.ts'
import { instructionAccess } from '../access.ts'
import { db } from '../db/index.ts'
import { organizationInstructions as organization, projectInstructions as project } from '../db/schema.ts'

export async function readOrbitInstructions(canvasId: string, userId: string): Promise<OrbitInstructions> {
  const access = await instructionAccess(userId, canvasId)
  if (!access) return { project: { text: '', canEdit: false } }
  const { workspaceId, editProject, editOrganization } = access
  const [[projectRow], [orgRow]] = await Promise.all([
    db
      .select()
      .from(project)
      .where(
        and(
          eq(project.canvasId, canvasId),
          workspaceId ? eq(project.workspaceId, workspaceId) : isNull(project.workspaceId),
        ),
      ),
    workspaceId ? db.select().from(organization).where(eq(organization.workspaceId, workspaceId)) : [],
  ])
  return {
    project: { text: projectRow?.text ?? '', canEdit: editProject },
    ...(workspaceId && { organization: { text: orgRow?.text ?? '', canEdit: editOrganization } }),
  }
}

export async function writeOrbitInstructions(
  canvasId: string,
  userId: string,
  scope: keyof OrbitInstructions,
  text: string,
  expectedWorkspaceId?: string | null,
): Promise<boolean> {
  const access = await instructionAccess(userId, canvasId)
  if (!access?.editProject) return false
  const { workspaceId } = access
  if (expectedWorkspaceId !== undefined && expectedWorkspaceId !== (workspaceId ?? null)) return false
  if (scope === 'organization') {
    if (!workspaceId || !access.editOrganization) return false
    if (text)
      await db
        .insert(organization)
        .values({ workspaceId, text })
        .onConflictDoUpdate({ target: organization.workspaceId, set: { text } })
    else await db.delete(organization).where(eq(organization.workspaceId, workspaceId))
  } else {
    if (text)
      await db
        .insert(project)
        .values({ canvasId, workspaceId, text })
        .onConflictDoUpdate({ target: project.canvasId, set: { workspaceId: workspaceId ?? null, text } })
    else
      await db
        .delete(project)
        .where(
          and(
            eq(project.canvasId, canvasId),
            workspaceId ? eq(project.workspaceId, workspaceId) : isNull(project.workspaceId),
          ),
        )
  }
  return true
}
