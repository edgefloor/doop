import type { ComponentProps } from 'react'
import { isDesktopShell } from '../../lib/shell'
import { cn } from '../../lib/utils'
import { AuthCard, AuthScreen } from '../ui/screen'

/** Signed-in desktop routes already reserve the tab strip above this viewport. */
export function AuthViewport({ children }: ComponentProps<typeof AuthScreen>) {
  return (
    <AuthScreen
      role="main"
      className={cn(
        'h-[calc(var(--app-height)-var(--app-inset,0px))] scroll-py-10 bg-sub px-3 py-5 sm:px-6 sm:py-7 dark:bg-paper',
        isDesktopShell() && 'pt-10 sm:pt-10',
      )}
    >
      {children}
    </AuthScreen>
  )
}

export function AuthPanel({ inSheet, className, ...props }: ComponentProps<typeof AuthCard>) {
  return (
    <AuthCard
      inSheet={inSheet}
      className={cn(
        'shrink-0 gap-4 [overflow-wrap:anywhere] [&_button]:whitespace-normal [&_h1]:text-balance',
        !inSheet &&
          'w-full max-w-[424px] rounded-panel border-0 p-5 shadow-elevation-1 sm:p-8 [&_[data-slot=wordmark]]:mb-2 [@media(max-height:600px)]:py-5',
        className,
      )}
      {...props}
    />
  )
}
