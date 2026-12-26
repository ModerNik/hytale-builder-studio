import { memo, useMemo, type ReactElement } from 'react'
import Markdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { cn } from '@/shared/lib/utils'
import { Link } from '@/shared/ui/primitives/link'
import { splitStreamingMarkdownBlocks } from './markdown-blocks'
import '@/shared/ui/common/composites.css'

const GFM = [remarkGfm]
const VARIANT = { docs: 'prose-docs', chat: 'prose-chat', log: 'prose-log' } as const

// The window blocks navigation away from the app, so a plain link does nothing: web links open in the
// browser (target _blank reaches the main process's window-open handler), anything else stays put.
const LINKS: Components = {
  a: ({ href = '', children }) =>
    /^https?:/i.test(href) ? (
      <Link href={href} external>
        {children}
      </Link>
    ) : (
      <Link href={href} onClick={(e) => e.preventDefault()}>
        {children}
      </Link>
    )
}

// The default drops a picture on a drive (D:/…) as an unknown scheme; the CSP decides what may load.
const url = (value: string, key: string): string =>
  key === 'src' ? value : defaultUrlTransform(value)

const MarkdownBlock = memo(function MarkdownBlock({
  content,
  components
}: {
  content: string
  components: Components
}): ReactElement {
  return (
    <Markdown remarkPlugins={GFM} components={components} urlTransform={url}>
      {content}
    </Markdown>
  )
})

/**
 * Markdown in the kit's prose styles. docs: DESIGN.md and help pages; chat: assistant replies and plans;
 * log: design-log rounds and other dense notes. Memoised, so a streaming transcript only re-parses the
 * message (and open block) that changed.
 */
export const Prose = memo(function Prose({
  children,
  variant = 'chat',
  streaming = false,
  components,
  className
}: {
  children: string
  variant?: keyof typeof VARIANT
  streaming?: boolean
  components?: Components
  className?: string
}): ReactElement {
  const mergedComponents = useMemo(
    () => (components ? { ...LINKS, ...components } : LINKS),
    [components]
  )
  const blocks = useMemo(
    () => (streaming ? splitStreamingMarkdownBlocks(children) : null),
    [streaming, children]
  )

  return (
    <div className={cn('prose', VARIANT[variant], className)}>
      {blocks ? (
        blocks.map((block, index) => (
          <MarkdownBlock key={index} content={block} components={mergedComponents} />
        ))
      ) : (
        <MarkdownBlock content={children} components={mergedComponents} />
      )}
    </div>
  )
})
