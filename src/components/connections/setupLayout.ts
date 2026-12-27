import { isDesktopShell } from '../../lib/shell'
import { cn } from '../../lib/utils'

// Radix portals sit outside the shell's inset wrapper. Leave room for the
// desktop tab strip even when a short window constrains the dialog height.
export function setupDialog() {
  return cn(
    'flex max-h-[calc(var(--app-height)-24px)] flex-col overflow-hidden p-0 sm:max-h-[calc(var(--app-height)-48px)]',
    'pointer-coarse:[&>button]:size-10 [&_[data-slot=button]]:max-w-full [&_[data-slot=button]]:whitespace-normal pointer-coarse:[&_[data-slot=button]]:min-h-11',
    isDesktopShell() &&
      'top-[calc(var(--app-height)/2+20px)] max-h-[calc(var(--app-height)-64px)] sm:max-h-[calc(var(--app-height)-64px)]',
  )
}

export const setupBody =
  'min-h-0 flex-1 scroll-py-5 overflow-y-auto overscroll-contain p-4 [overflow-wrap:anywhere] sm:p-6 [&_[data-slot=modal-title]]:pr-10'

export const setupFooter =
  'mt-0 shrink-0 items-center border-t border-line-soft bg-surface px-4 py-3 sm:px-6 [@media(max-height:400px)]:py-2'
