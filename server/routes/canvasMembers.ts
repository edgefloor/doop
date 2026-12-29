import type express from 'express'
import { eq, inArray } from 'drizzle-orm'
import { store } from '../store.ts'
import { mentionablePeople } from '../canvasPeople.ts'
import { avatarUrl } from '../../shared/avatar.ts'
import { canManageCanvas, canvasSharing } from '../access.ts'
import { isCanvasRole } from '../../shared/canvasRole.ts'
import { db } from '../db/index.ts'
import * as authSchema from '../db/auth-schema.ts'
import { reportError } from '../errorReports.ts'
import { emailShare } from '../canvasShares.ts'
import * as userEvents from '../userEvents.ts'
import { requireCanvas } from '../middleware/canvasAccess.ts'
import { loadCanvas, loadCanvasContent } from '../middleware/canvasLoading.ts'

export function mountCanvasMemberRoutes(app: express.Express): void {
  // Invitations, workspace roles and link grants add up. Owners and workspace
  // admins manage invites, invitees can leave, and anyone with access sees the list.
  app.get('/api/canvases/:id/members', loadCanvasContent, async (req, res) => {
    const c = await requireCanvas(req, res, req.params.id, 'view')
    if (!c) return
    // Keep every grant in Share on the same access read. Other callers keep the plain list.
    const withAccess = req.query.access === '1'
    const sharing = withAccess ? await canvasSharing(req.user!.id, c.id) : undefined
    if (withAccess && !sharing) return res.status(403).json({ error: 'access changed' })
    const ownerId = sharing ? sharing.ownerId : c.ownerId
    const invited = sharing ? sharing.invites.keys() : (c.memberIds ?? [])
    const ids = [...(ownerId ? [ownerId] : []), ...invited]
    const rows = ids.length
      ? await db
          .select({
            id: authSchema.user.id,
            name: authSchema.user.name,
            email: authSchema.user.email,
            image: authSchema.user.image,
          })
          .from(authSchema.user)
          .where(inArray(authSchema.user.id, ids))
      : []
    const byId = new Map(rows.map((r) => [r.id, r]))
    const members = ids.map((id) => ({
      userId: id,
      name: byId.get(id)?.name ?? 'Unknown',
      email: byId.get(id)?.email ?? '',
      image: avatarUrl(byId.get(id)?.image),
      owner: id === ownerId,
      ...(id === ownerId
        ? {}
        : {
            role: sharing ? sharing.invites.get(id) : (c.memberRoles?.[id] ?? 'edit'),
            inherited: sharing?.inherited.get(id),
          }),
    }))
    res
      .set('Cache-Control', 'private, no-store')
      .json(sharing ? { members, canManage: sharing.canManage, linkAccess: sharing.linkAccess } : members)
  })

  /* the people a comment may @mention (owner, members, workspace members),
     names and faces only, for the comment field's picker */
  app.get('/api/canvases/:id/people', loadCanvas, async (req, res) => {
    const c = await requireCanvas(req, res, req.params.id, 'comment')
    if (!c) return
    mentionablePeople(c)
      .then((people) => res.json(people))
      .catch((err: unknown) => {
        reportError(err, { where: 'canvas.people', req })
        res.status(500).json({ error: 'could not list the people on this canvas' })
      })
  })

  app.post('/api/canvases/:id/members', loadCanvas, async (req, res) => {
    const c = await requireCanvas(req, res, req.params.id, 'edit')
    if (!c) return
    if (!(await canManageCanvas(req.user!.id, c)))
      return res.status(403).json({ error: 'only the owner or a workspace admin can invite people' })
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''
    if (!email) return res.status(400).json({ error: 'email required' })
    const role: unknown = req.body?.role ?? 'edit'
    if (!isCanvasRole(role)) return res.status(400).json({ error: 'role must be view, comment or edit' })
    const [row] = await db
      .select({
        id: authSchema.user.id,
        name: authSchema.user.name,
        email: authSchema.user.email,
        image: authSchema.user.image,
      })
      .from(authSchema.user)
      .where(eq(authSchema.user.email, email))
    if (!row) return res.status(404).json({ error: 'no Tondo account with that email — ask them to sign up first' })
    if (row.id === c.ownerId) return res.status(400).json({ error: 'the owner already has access' })
    const isNew = !c.memberIds?.includes(row.id)
    if (isNew) {
      await store.addMember(c.id, row.id, req.user!.id, role)
      void emailShare(req.user!, row.id, c, role)
      userEvents.notifyUsers([row.id], { type: 'canvases' })
    } else await store.setMemberRole(c.id, row.id, role)
    res.json({ userId: row.id, name: row.name, email: row.email, image: avatarUrl(row.image), owner: false, role })
  })

  /* What one invited person may do on the canvas: view, comment or edit. */
  app.patch('/api/canvases/:id/members/:userId', loadCanvas, async (req, res) => {
    const c = await requireCanvas(req, res, req.params.id, 'edit')
    if (!c) return
    if (!(await canManageCanvas(req.user!.id, c)))
      return res.status(403).json({ error: 'only the owner or a workspace admin can change what people may do' })
    const role: unknown = req.body?.role
    if (!isCanvasRole(role)) return res.status(400).json({ error: 'role must be view, comment or edit' })
    if (!(await store.setMemberRole(c.id, req.params.userId, role)))
      return res.status(404).json({ error: 'not a collaborator' })
    res.json({ ok: true, role })
  })

  /* Take someone off the canvas: whoever may invite (its owner, the workspace's
     admins), or the person themselves, leaving */
  app.delete('/api/canvases/:id/members/:userId', loadCanvas, async (req, res) => {
    const c = await requireCanvas(req, res, req.params.id, 'view')
    if (!c) return
    if (!(await canManageCanvas(req.user!.id, c)) && req.params.userId !== req.user!.id)
      return res.status(403).json({ error: 'only the owner or a workspace admin can remove collaborators' })
    if (!(await store.removeMember(c.id, req.params.userId)))
      return res.status(404).json({ error: 'not a collaborator' })
    userEvents.notifyUsers([req.params.userId], { type: 'canvases' })
    /* an open tab of theirs stops hearing the room */
    res.json({ ok: true })
  })
}
