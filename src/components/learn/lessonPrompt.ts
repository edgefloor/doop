import { canvasPrompt } from '@/lib/canvasPrompt'
import type { LearnLesson } from '../../../shared/learn'

// Keep the trusted canvas instructions separate from the published exercise.
// No canvas titles, frame text, user profile or other design data go to the clipboard.
export function lessonPrompt(canvasId: string, lesson: LearnLesson, prompt: string) {
  const list = (label: string, values: string[]) =>
    values.length ? [label, ...values.map((value) => '- ' + value)].join('\n') : ''
  return [
    canvasPrompt(canvasId),
    'Exercise prompt',
    prompt,
    list('Starting assets', lesson.assets),
    list('Reference images', lesson.references),
    list('Expected elements', lesson.expectedElements),
    list('Acceptance criteria', lesson.criteria),
  ]
    .filter(Boolean)
    .join('\n\n')
}
