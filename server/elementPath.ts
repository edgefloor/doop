import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { isElement, kidsOf } from './componentEngine.ts'

export function pathTo(el: Tree.Element): string {
  const steps: string[] = []
  let node: Tree.Element | undefined = el
  while (node && node.tagName !== 'html') {
    const parent: Tree.ParentNode | null = node.parentNode
    if (!parent) break
    const tag: string = node.tagName
    const nth = kidsOf(parent)
      .filter((kid) => kid.tagName === tag)
      .indexOf(node)
    steps.unshift(`${tag}:nth-of-type(${nth + 1})`)
    node = isElement(parent) ? parent : undefined
  }
  return steps.join(' > ')
}
