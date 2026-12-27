import * as React from 'react'

import { cn } from '@/lib/utils'
import { CheckIcon } from './icons'

export interface StatusLabelProps extends React.ComponentProps<'span'> {
  /** Confirm a connection with a quiet check next to its label. */
  tone?: 'done' | 'muted'
}

/** A caption saying whether something is live: the "connected /
 *  not connected" line on an integration card or an automation step. */
function StatusLabel({ tone = 'muted', className, children, ...props }: StatusLabelProps) {
  return (
    <span
      data-slot="status-label"
      className={cn(
        'inline-flex flex-none items-center gap-1.5 text-caption',
        tone === 'done' ? 'text-ink-soft' : 'text-ink-faint',
        className,
      )}
      {...props}
    >
      {tone === 'done' && <CheckIcon aria-hidden size={12} />}
      {children}
    </span>
  )
}

export { StatusLabel }
