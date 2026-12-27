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
      <DashHeader variant="bare">
        {slug && (
          <Button variant="bare" className="max-md:min-h-11" onClick={() => navigate('/learn')}>
            <ArrowLeftIcon />
            {labels.learn}
          </Button>
        )}
        <span className="flex-1" />
        {lesson && <ShareLesson slug={lesson.slug} />}
        {catalog && catalog.scopes.length > 0 && (
          <Button className="max-md:min-h-11" onClick={() => navigate('/learn/instructor')}>
            {labels.instructor}
          </Button>
        )}
      </DashHeader>
      <DashContent>
        <main className="mx-auto max-w-[1000px] text-copy text-ink [overflow-wrap:anywhere]">
          {!data ? (
            <Skeleton shape="card" role="status" aria-label={t('common.loading')} />
          ) : data === 'error' ? (
            <EmptyState
              title={labels.failed}
              description={labels.retry}
              action={
                <Button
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
            <EmptyState title={labels.unavailable} description={labels.access} />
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
      <DashTitle>{labels.learn}</DashTitle>
      <DashSubtitle>{labels.intro}</DashSubtitle>
      {!catalog.lessons.length && (
        <EmptyState
          variant="dashed"
          className="mt-8"
          illustration={<BookOpenIcon size={28} />}
          title={labels.empty}
          description={labels.noLessons}
        />
      )}
      {outline(catalog.lessons).map(({ course, modules }) => {
        const lessons = modules.flatMap((m) => m.lessons)
        const completed = lessons.filter((l) => attempts.get(l.slug)?.completed).length
        return (
          <section key={course} className="mt-9">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-heading font-semibold">{course}</h2>
              <div className="flex items-center gap-3 text-label text-ink-soft">
                <Progress aria-label={labels.completed} className="w-24" value={completed} max={lessons.length} />
                {labels.completed} {completed} / {lessons.length}
              </div>
            </div>
            {modules.map(({ name, lessons }) => (
              <div key={name} className="mt-5">
                <h3 className="mb-2 text-copy font-medium text-ink-soft">{name}</h3>
                <Card className="divide-y divide-line-soft overflow-hidden">
                  {lessons.map((lesson, index) => {
                    const attempt = attempts.get(lesson.slug)
                    return (
                      <LessonLink
                        key={lesson.slug}
                        slug={lesson.slug}
                        className="flex items-center gap-3 px-3 py-4 hover:bg-sub focus-visible:outline-offset-[-3px] sm:gap-5 sm:px-5"
                      >
                        <span className="font-mono text-label text-ink-soft">{String(index + 1).padStart(2, '0')}</span>
                        {lesson.references[0] && (
                          <img
                            className="hidden h-14 w-24 rounded-row bg-sub object-cover shadow-ring sm:block"
                            src={lesson.references[0]}
                            referrerPolicy="no-referrer"
                            loading="lazy"
                            alt=""
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-lead font-medium">{lesson.title}</span>
                            {attempt && (
                              <Badge tone={attempt.completed ? 'success' : 'outline'}>
                                {attempt.completed ? labels.completed : labels.inProgress} · v{attempt.version}
                              </Badge>
                            )}
                          </div>
                          <p className="mt-1 line-clamp-2 text-body text-ink-soft">{lesson.summary}</p>
                        </div>
                        <span className="hidden text-label text-ink-soft sm:block">v{lesson.version}</span>
                        <ChevronRightIcon className="shrink-0 text-ink-soft" />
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
