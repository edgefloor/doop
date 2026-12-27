import type { LearnDraft } from '../../../shared/learn'

/** Titles group lessons even when two instructors gave the same group different
 * positions. Use the earliest position for that group, then sort its contents. */
function orderedGroups<T>(items: T[], name: (item: T) => string, order: (item: T) => number) {
  const groups = new Map<string, T[]>()
  for (const item of [...items].sort((a, b) => order(a) - order(b) || name(a).localeCompare(name(b)))) {
    const key = name(item)
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return Array.from(groups)
}

export function outline<T extends LearnDraft>(lessons: T[]) {
  return orderedGroups(
    lessons,
    (l) => l.course,
    (l) => l.courseOrder,
  ).map(([course, items]) => ({
    course,
    modules: orderedGroups(
      items,
      (l) => l.module,
      (l) => l.moduleOrder,
    ).map(([name, lessons]) => ({
      name,
      lessons: lessons.sort((a, b) => a.lessonOrder - b.lessonOrder || a.slug.localeCompare(b.slug)),
    })),
  }))
}
