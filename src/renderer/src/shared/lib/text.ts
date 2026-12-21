import type { ReactNode } from 'react'

/** Markdown emphasis and code ticks off, for one-line previews. */
export const plain = (md: string): string => md.replace(/\*\*|__|`/g, '')

/** Text of a heading's children, for its id. */
export const text = (c: ReactNode): string =>
  typeof c === 'string' || typeof c === 'number'
    ? String(c)
    : Array.isArray(c)
      ? c.map(text).join('')
      : c && typeof c === 'object' && 'props' in c
        ? text((c.props as { children?: ReactNode }).children)
        : ''
