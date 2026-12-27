import { useEffect, useState } from 'react'
import { AppRail, railLayout } from '@/components/AppRail'
import { LearnLaunch } from '@/components/learn/LearnLaunch'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { DashLayout, DashMain, DashHeader, DashContent, DashTitle, DashSubtitle } from '@/components/ui/dash'
import { EmptyState } from '@/components/ui/empty-state'
import { ArrowLeftIcon, BookOpenIcon, ChevronRightIcon } from '@/components/ui/icons'
import { Skeleton } from '@/components/ui/skeleton'
import { Progress } from '@/components/ui/progress'
import { ApiError, req } from '@/lib/api'
import { useT } from '@/lib/i18n'
import { navigate } from '@/lib/navigate'
import { learnApi, type LearnCatalog, type LearnDashboard } from '../../../shared/learn'
import { Instructor } from './Instructor'
import { LessonBrief, LessonLink, ShareLesson } from './LessonBrief'
import { useLearn } from './locale'
import { outline } from './outline'

export default function LearnPage() {
  const slug = location.pathname.replace(/^\/learn\/?/, '').replace(/\/$/, '')
  return (
    <DashLayout className={railLayout}>
      <AppRail active="learn" />
      <DashMain className="[background:var(--paper)]">
        <LearnView key={slug} slug={slug} />
      </DashMain>
    </DashLayout>
  )
}

function LearnView({ slug }: { slug: string }) {
  const t = useT()
  const labels = useLearn()
  const instructor = slug === 'instructor'
  const [data, setData] = useState<LearnDashboard | LearnCatalog | 'error' | 'missing' | null>(null)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let current = true
    req<LearnDashboard | LearnCatalog>(instructor ? learnApi.instructor : learnApi.catalog)
      .then((result) => {
        if (current) setData(result)
      })
      .catch((error) => {
        if (current) setData(error instanceof ApiError && [403, 404].includes(error.status) ? 'missing' : 'error')
      })
    return () => {
      current = false
    }
  }, [instructor, retry])

  const catalog = data && typeof data === 'object' && 'lessons' in data ? data : null
  const lesson = catalog?.lessons.find((item) => item.slug === slug)
  const attempt = catalog?.attempts.find((item) => item.slug === slug) ?? null
  return (
    <>
      <DashHeader variant="bare" className={slug ? 'md:h-auto md:flex-wrap md:py-3' : 'md:hidden'}>
        {slug && (
          <Button variant="bare" className="max-md:min-h-11" onClick={() => navigate('/learn')}>
            <ArrowLeftIcon />
            {labels.learn}
          </Button>
        )}
        <span className="flex-1" />
        {lesson && <ShareLesson slug={lesson.slug} />}
        {slug && catalog && catalog.scopes.length > 0 && (
          <Button className="max-md:min-h-11" onClick={() => navigate('/learn/instructor')}>
            {labels.instructor}
          </Button>
        )}
      </DashHeader>
      <DashContent className={slug ? 'pt-2 md:pt-3 lg:pr-10' : 'pt-2 md:pt-10 lg:pr-10'}>
        <main className="max-w-[1080px] text-copy text-ink [overflow-wrap:anywhere]">
          {!data ? (
            <div role="status" aria-label={t('common.loading')} aria-busy className="space-y-4">
              <Skeleton className="h-8 w-40" />
              <Skeleton className="mb-8 h-4 w-2/3" />
              {[0, 1, 2].map((index) => (
                <Skeleton key={index} shape="row" index={index} className="h-24" />
              ))}
            </div>
          ) : data === 'error' ? (
            <EmptyState
              role="alert"
              variant="dashed"
              title={labels.failed}
              description={labels.retry}
              action={
                <Button
                  className="max-md:min-h-11"
                  onClick={() => {
                    setData(null)
                    setRetry(retry + 1)
                  }}
                >
                  {t('common.retry')}
                </Button>
              }
            />
          ) : typeof data === 'object' && 'entries' in data && data.scopes.length > 0 ? (
            <Instructor dashboard={data} />
          ) : catalog && !slug ? (
            <Catalog catalog={catalog} />
          ) : lesson ? (
            <LessonBrief lesson={lesson} actions={<LearnLaunch lesson={lesson} attempt={attempt} />} />
          ) : (
            <EmptyState
              variant="dashed"
              title={labels.unavailable}
              description={labels.access}
              illustration={<BookOpenIcon size={28} />}
            />
          )}
        </main>
      </DashContent>
    </>
  )
}

function Catalog({ catalog }: { catalog: LearnCatalog }) {
  const labels = useLearn()
  const attempts = new Map(catalog.attempts.map((item) => [item.slug, item]))
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <DashTitle className="font-semibold tracking-tight md:text-workspace">{labels.learn}</DashTitle>
        {catalog.scopes.length > 0 && (
          <Button className="max-md:min-h-11" onClick={() => navigate('/learn/instructor')}>
            {labels.instructor}
            <ChevronRightIcon />
          </Button>
        )}
      </div>
      <DashSubtitle className="text-copy">{labels.intro}</DashSubtitle>
      {!catalog.lessons.length && (
        <EmptyState
          variant="dashed"
          className="mt-6 border-solid bg-surface/60 py-12 md:py-16"
          illustration={
            <span aria-hidden className="grid size-14 place-items-center rounded-panel bg-sub text-ink shadow-ring">
              <BookOpenIcon size={28} />
            </span>
          }
          title={labels.empty}
          description={labels.noLessons}
        />
      )}
      {outline(catalog.lessons).map(({ course, modules }) => {
        const lessons = modules.flatMap((m) => m.lessons)
        const completed = lessons.filter((l) => attempts.get(l.slug)?.completed).length
        return (
          <section key={course} className="mt-8 border-t border-line pt-5 md:mt-10 md:pt-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-heading font-semibold tracking-tight">{course}</h2>
              <div className="flex flex-wrap items-center gap-3 text-label text-ink-soft tabular-nums">
                <Progress
                  aria-label={course + ' · ' + labels.completed}
                  className="h-1.5 w-24 [&>[data-slot=progress-indicator]]:bg-ink"
                  value={completed}
                  max={lessons.length}
                />
                {labels.completed} {completed} / {lessons.length}
              </div>
            </div>
            {modules.map(({ name, lessons }) => (
              <div key={name} className="mt-5">
                <h3 className="mb-2.5 text-copy font-medium text-ink-soft">{name}</h3>
                <Card className="divide-y divide-line-soft overflow-hidden">
                  {lessons.map((lesson, index) => {
                    const attempt = attempts.get(lesson.slug)
                    return (
                      <LessonLink
                        key={lesson.slug}
                        slug={lesson.slug}
                        className="group flex items-center gap-3 p-3 transition-colors hover:bg-sub focus-visible:bg-sub focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink sm:gap-4 sm:px-5 sm:py-4"
                      >
                        <div
                          aria-hidden
                          className="relative grid h-12 w-14 shrink-0 place-items-center overflow-hidden rounded-row bg-sub font-mono text-label text-ink-soft shadow-ring sm:h-16 sm:w-24"
                        >
                          {String(index + 1).padStart(2, '0')}
                          {lesson.references[0] && (
                            <img
                              className="absolute inset-0 size-full bg-sub object-cover"
                              src={lesson.references[0]}
                              referrerPolicy="no-referrer"
                              loading="lazy"
                              onError={(event) => {
                                event.currentTarget.hidden = true
                              }}
                              alt=""
                            />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-copy font-semibold tracking-tight sm:text-lead">{lesson.title}</span>
                            {attempt && (
                              <Badge tone={attempt.completed ? 'success' : 'outline'}>
                                {attempt.completed ? labels.completed : labels.inProgress} · v{attempt.version}
                              </Badge>
                            )}
                          </div>
                          <p className="mt-1 line-clamp-2 text-body text-ink-soft">{lesson.summary}</p>
                        </div>
                        <span className="hidden text-label text-ink-soft sm:block">v{lesson.version}</span>
                        <ChevronRightIcon className="shrink-0 text-ink-soft group-hover:text-ink" />
                      </LessonLink>
                    )
                  })}
                </Card>
              </div>
            ))}
          </section>
        )
      })}
    </>
  )
}
