import { useState, type ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CardTitle } from '@/components/ui/card'
import { CodeBlock } from '@/components/ui/code-block'
import { DashSubtitle, DashTitle } from '@/components/ui/dash'
import { ExportIcon, LinkIcon, PlayIcon } from '@/components/ui/icons'
import { useT } from '@/lib/i18n'
import { navigate } from '@/lib/navigate'
import type { LearnDraft, LearnLesson } from '../../../shared/learn'
import { useLearn } from './locale'

function lessonPath(slug: string) {
  return '/learn/' + encodeURIComponent(slug)
}

export function LessonLink({ slug, children, className }: { slug: string; children: ReactNode; className?: string }) {
  const href = lessonPath(slug)
  return (
    <a
      href={href}
      className={className}
      onClick={(event) => {
        if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigate(href)
      }}
    >
      {children}
    </a>
  )
}

export function ShareLesson({ slug }: { slug: string }) {
  const labels = useLearn()
  const t = useT()
  const [copied, setCopied] = useState<boolean | null>(null)
  const url = new URL(lessonPath(slug), location.origin).href
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Button
        className="max-md:min-h-11"
        onClick={() => void copy()}
        onBlur={() => {
          if (copied) setCopied(null)
        }}
      >
        <LinkIcon />
        {copied ? t('common.copied') : labels.copyLink}
      </Button>
      {copied === false && <span className="select-all text-label [overflow-wrap:anywhere]">{url}</span>}
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0 space-y-3">
      <CardTitle className="font-semibold tracking-tight">{title}</CardTitle>
      {children}
    </section>
  )
}

// Previews can include URLs the server hasn't validated yet.
function safeURL(value: string) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url : null
  } catch {
    return null
  }
}

export function LessonBrief({ lesson, actions }: { lesson: LearnLesson | LearnDraft; actions?: ReactNode }) {
  const labels = useLearn()
  const t = useT()
  const whop = safeURL(lesson.whopUrl)
  const details = [
    [labels.model, lesson.model],
    [labels.effort, lesson.effort],
    [labels.date, lesson.date],
    [labels.settings, lesson.settings],
    [labels.template, lesson.template && `${lesson.template.id} · v${lesson.template.version}`],
    [
      labels.brand,
      lesson.brand && `${lesson.brand.kit.id} · v${lesson.brand.kit.version} · ${labels[lesson.brand.mode]}`,
    ],
  ] as const
  return (
    <article className="space-y-6 text-ink">
      <div>
        <div className="mb-3 flex flex-wrap items-center gap-2 text-label font-medium text-ink-soft">
          {lesson.course} / {lesson.module}
          <Badge tone="outline">{'version' in lesson ? 'v' + lesson.version : labels.draft}</Badge>
        </div>
        <DashTitle className="font-semibold tracking-tight md:text-workspace">
          {lesson.title || labels.untitled}
        </DashTitle>
        <DashSubtitle className="max-w-[72ch] whitespace-pre-wrap text-copy">{lesson.summary}</DashSubtitle>
        <div className="mt-5 flex flex-wrap items-start gap-3 empty:hidden">
          {actions}
          {whop && /(^|\.)whop\.com$/i.test(whop.hostname) && (
            <Button asChild size="lg" className="max-w-full whitespace-normal text-center max-xs:w-full">
              <a target="_blank" rel="noopener noreferrer" href={whop.href}>
                <PlayIcon />
                {labels.whop}
                <ExportIcon />
              </a>
            </Button>
          )}
        </div>
      </div>
      <div className="grid items-start gap-6 border-t border-line pt-6 lg:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)] lg:gap-8">
        <div className="grid min-w-0 gap-6 empty:hidden">
          {lesson.references.length > 0 && (
            <Section title={labels.references}>
              <div className="grid gap-3 sm:grid-cols-2">
                {lesson.references.map(
                  (src, i) =>
                    safeURL(src) && (
                      <a
                        key={i}
                        href={src}
                        rel="noopener noreferrer"
                        target="_blank"
                        className="grid place-items-center rounded-row bg-sub shadow-ring only:col-span-full hover:shadow-ring-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
                      >
                        <img
                          src={src}
                          referrerPolicy="no-referrer"
                          loading="lazy"
                          alt={t('lesson.reference', { number: i + 1 })}
                          className="max-h-96 w-full rounded-row object-contain"
                        />
                      </a>
                    ),
                )}
              </div>
            </Section>
          )}
          {lesson.prompts.length > 0 && (
            <Section title={labels.prompts}>
              {lesson.prompts.map((prompt, i) => (
                <div key={i}>
                  <p className="mb-2 text-label text-ink-soft">
                    {labels.prompt} {i + 1}
                  </p>
                  <CodeBlock
                    className="min-h-14 min-w-0 wrap-anywhere text-label leading-relaxed break-normal max-md:[&_button]:min-h-9"
                    text={prompt}
                  />
                </div>
              ))}
            </Section>
          )}
        </div>
        <div className="grid min-w-0 gap-5 divide-y divide-line-soft rounded-panel bg-surface p-4 shadow-ring sm:p-5 [&>section:not(:last-child)]:pb-5">
          <Section title={labels.setup}>
            <dl className="grid gap-3">
              {details.map(
                ([title, value]) =>
                  value && (
                    <div key={title}>
                      <dt className="mb-0.5 text-label text-ink-soft">{title}</dt>
                      <dd className="select-text whitespace-pre-wrap">{value}</dd>
                    </div>
                  ),
              )}
            </dl>
            <p className="border-t border-line-soft pt-3 text-body text-ink-soft">{labels.clients}</p>
          </Section>
          {lesson.assets.length > 0 && (
            <Section title={labels.assets}>
              {lesson.assets.map(
                (src, i) =>
                  safeURL(src) && (
                    <a
                      key={i}
                      className="flex min-h-9 items-start gap-2 py-1 text-body underline underline-offset-2 focus-visible:outline-2 max-md:min-h-11"
                      href={src}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <ExportIcon className="shrink-0" />
                      {src}
                    </a>
                  ),
              )}
            </Section>
          )}
          {(['expectedElements', 'criteria'] as const).map(
            (key) =>
              lesson[key].length > 0 && (
                <Section key={key} title={labels[key]}>
                  <ul className="list-disc space-y-2 pl-4">
                    {lesson[key].map((item, i) => (
                      <li key={i} className="whitespace-pre-wrap">
                        {item}
                      </li>
                    ))}
                  </ul>
                </Section>
              ),
          )}
        </div>
      </div>
    </article>
  )
}
