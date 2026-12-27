import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { DashTitle, DashSubtitle } from '@/components/ui/dash'
import { EditIcon, PlusIcon } from '@/components/ui/icons'
import type { LearnDashboard, LearnEntry } from '../../../shared/learn'
import { LessonEditor } from './LessonEditor'
import { LessonLink, ShareLesson } from './LessonBrief'
import { useLearn } from './locale'
import { outline } from './outline'

export function Instructor({ dashboard }: { dashboard: LearnDashboard }) {
  const labels = useLearn()
  const [entries, setEntries] = useState(dashboard.entries)
  const [editing, setEditing] = useState<LearnEntry | 'new' | null>(null)
  const [notice, setNotice] = useState<string>()
  const scope = dashboard.scopes[0]
  if (!scope) return null
  if (editing)
    return (
      <LessonEditor
        entry={editing === 'new' ? null : editing}
        dashboard={dashboard}
        initialScope={dashboard.scopes.includes('organization') ? 'organization' : scope}
        entries={entries}
        onCancel={() => setEditing(null)}
        onSaved={(saved, publish) => {
          setEntries([saved, ...entries.filter((item) => item.draft.slug !== saved.draft.slug)])
          setNotice(publish ? labels.published + ' · v' + saved.publishedVersion : labels.saved)
          setEditing(null)
        }}
      />
    )
  const bySlug = new Map(entries.map((item) => [item.draft.slug, item]))
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <DashTitle>{labels.instructor}</DashTitle>
        <Button
          variant="primary"
          className="max-md:min-h-11"
          onClick={() => {
            setNotice(undefined)
            setEditing('new')
          }}
        >
          <PlusIcon />
          {labels.newLesson}
        </Button>
      </div>
      <DashSubtitle>{labels.privacy}</DashSubtitle>
      {notice && (
        <p role="status" className="mt-4 text-body text-success-ink">
          {notice}
        </p>
      )}
      {!entries.length && <Card className="mt-6 p-6 text-ink-soft">{labels.noDrafts}</Card>}
      {outline(entries.map((item) => item.draft)).map(({ course, modules }) => (
        <section key={course} className="mt-8">
          <h2 className="text-heading font-semibold">{course || labels.untitled}</h2>
          {modules.map(({ name, lessons }) => (
            <div key={name} className="mt-4">
              <h3 className="mb-2 font-medium text-ink-soft">{name || labels.untitled}</h3>
              <Card className="divide-y divide-line-soft">
                {lessons.map((draft) => {
                  const entry = bySlug.get(draft.slug)!
                  return (
                    <div className="flex flex-wrap items-center gap-4 p-4" key={draft.slug}>
                      <div className="w-full min-w-0 sm:flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-lead font-medium">{draft.title || draft.slug}</span>
                          <Badge tone={entry.publishedVersion ? 'success' : 'outline'}>
                            {entry.publishedVersion ? labels.published + ' · v' + entry.publishedVersion : labels.draft}
                          </Badge>
                        </div>
                        <p className="mt-1 text-label text-ink-soft">
                          {dashboard.workspaces.find((item) => item.id === entry.workspaceId)?.name ??
                            labels[draft.scope]}{' '}
                          · {labels.started} {entry.started} · {labels.completed} {entry.completed}
                        </p>
                      </div>
                      {entry.publishedVersion && (
                        <>
                          <LessonLink className="py-2 text-body underline underline-offset-2" slug={draft.slug}>
                            {labels.viewLive}
                          </LessonLink>
                          <ShareLesson slug={draft.slug} />
                        </>
                      )}
                      <Button
                        className="max-md:min-h-11"
                        onClick={() => {
                          setNotice(undefined)
                          setEditing(entry)
                        }}
                      >
                        <EditIcon />
                        {labels.edit}
                      </Button>
                    </div>
                  )
                })}
              </Card>
            </div>
          ))}
        </section>
      ))}
    </>
  )
}
