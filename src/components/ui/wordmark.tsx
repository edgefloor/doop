import * as React from 'react'

import { cn } from '@/lib/utils'
import { Dough } from '../Logo'

function Wordmark({
  size = 'md',
  className,
  children,
  ...props
}: React.ComponentProps<'span'> & { size?: 'sm' | 'md' }) {
  return (
    <span
      data-slot="wordmark"
      className={cn(
        'flex items-center gap-3 font-display font-extrabold tracking-[-0.01em]',
        size === 'sm' ? 'gap-2 text-lead/4.5' : 'text-heading/5.5',
        className,
      )}
      {...props}
    >
      <Dough className={size === 'sm' ? 'w-[92px]' : 'w-[110px]'} />
      <span className="sr-only">Tondo</span>
      {children}
    </span>
  )
}

export { Wordmark }
