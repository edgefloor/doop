import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { DashTitle, DashSubtitle } from '@/components/ui/dash'
import { BookOpenIcon, EditIcon, PlusIcon } from '@/components/ui/icons'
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
        <DashTitle className="font-semibold tracking-tight md:text-workspace">{labels.instructor}</DashTitle>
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
      <DashSubtitle className="text-copy">{labels.privacy}</DashSubtitle>
      {notice && (
        <p role="status" className="mt-4 text-body text-success-ink">
          {notice}
        </p>
      )}
      {!entries.length && (
        <Card
          tone="flat"
          className="mt-6 flex flex-col items-center gap-4 bg-surface/60 px-6 py-12 text-center text-copy text-ink-soft md:py-16"
        >
          <BookOpenIcon size={28} aria-hidden />
          {labels.noDrafts}
        </Card>
      )}
      {outline(entries.map((item) => item.draft)).map(({ course, modules }) => (
        <section key={course} className="mt-8 border-t border-line pt-5 md:mt-10 md:pt-6">
          <h2 className="text-heading font-semibold tracking-tight">{course || labels.untitled}</h2>
          {modules.map(({ name, lessons }) => (
            <div key={name} className="mt-4">
              <h3 className="mb-2.5 font-medium text-ink-soft">{name || labels.untitled}</h3>
              <Card className="divide-y divide-line-soft">
                {lessons.map((draft) => {
                  const entry = bySlug.get(draft.slug)!
                  return (
                    <div className="flex flex-wrap items-center gap-2 p-3 sm:gap-3 sm:px-5 sm:py-4" key={draft.slug}>
                      <div className="w-full min-w-0 sm:flex-[1_1_240px]">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-copy font-semibold tracking-tight sm:text-lead">
                            {draft.title || draft.slug}
                          </span>
                          <Badge tone={entry.publishedVersion ? 'success' : 'outline'}>
                            {entry.publishedVersion ? labels.published + ' · v' + entry.publishedVersion : labels.draft}
                          </Badge>
                        </div>
                        <p className="mt-1 text-label text-ink-soft tabular-nums">
                          {dashboard.workspaces.find((item) => item.id === entry.workspaceId)?.name ??
                            labels[draft.scope]}{' '}
                          · {labels.started} {entry.started} · {labels.completed} {entry.completed}
                        </p>
                      </div>
                      {entry.publishedVersion && (
                        <>
                          <LessonLink
                            className="inline-flex items-center rounded-row py-2 text-body font-medium underline underline-offset-4 focus-visible:outline-2 max-md:min-h-11 max-xs:w-full"
                            slug={draft.slug}
                          >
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
