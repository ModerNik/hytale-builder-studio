import * as React from 'react'
import { Loader2Icon } from 'lucide-react'
import { cn } from '@/shared/lib/utils'

/**
 * A spinning ring that means work is happening. Under reduced motion it stands still; pair it with text.
 * Pass label="" when visible text already says it.
 */
function Spinner({
  className,
  label = 'Loading',
  ...props
}: React.ComponentProps<'svg'> & { label?: string }): React.ReactElement {
  return (
    <Loader2Icon
      data-slot="spinner"
      {...(label ? { role: 'status', 'aria-label': label } : { 'aria-hidden': true })}
      className={cn('size-4 shrink-0 animate-spin motion-reduce:animate-none', className)}
      {...props}
    />
  )
}

/** A line of text for work in progress: "Checking…" */
function LoadingText({
  className,
  children,
  ...props
}: React.ComponentProps<'span'>): React.ReactElement {
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5', className)} {...props}>
      <Spinner label="" className="size-3.5" />
      <span className="min-w-0">{children}</span>
    </span>
  )
}

export { Spinner, LoadingText }
