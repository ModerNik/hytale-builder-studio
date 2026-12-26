import {
  createContext,
  useContext,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement
} from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import { Prose } from '@/shared/ui/code/Prose'
import { Tip } from '@/shared/ui/common/Tip'
import { renderLabel, renderLabels } from '@/entities/build/model/workspace'
import { replyPicturePath, withoutOpenPicture } from '../model/reply-pictures'
import { ShownRenders } from './ActivityRow'

export interface ReplyPicturesProps {
  /** Serves a picture; without it a reply shows only the pictures' captions. */
  fileUrl?: (path: string) => string
  /** Opens every picture of the reply at `path`, `labels` naming them by path. */
  onOpenRenders?: (
    group: readonly string[],
    path: string,
    labels?: Readonly<Record<string, string>>
  ) => void
}

const Pictures = createContext<{
  fileUrl?: ReplyPicturesProps['fileUrl']
  open: (path: string) => void
}>({ open: () => undefined })

/** The pictures of a paragraph that holds nothing else, or null. */
function picturesOf(node: ExtraProps['node']): { path: string; label: string }[] | null {
  const pictures: { path: string; alt: string }[] = []
  for (const child of node?.children ?? []) {
    if (child.type === 'text' && !child.value.trim()) continue
    if (child.type === 'element' && child.tagName === 'br') continue
    if (child.type !== 'element' || child.tagName !== 'img') return null
    const path = replyPicturePath(String(child.properties.src ?? ''))
    if (!path) return null
    pictures.push({ path, alt: String(child.properties.alt ?? '') })
  }
  const names = renderLabels(pictures.map((p) => p.path))
  return pictures.length
    ? pictures.map(({ path, alt }, i) => ({ path, label: alt || names[i] }))
    : null
}

function Paragraph({ node, children }: ComponentProps<'p'> & ExtraProps): ReactElement {
  const { fileUrl, open } = useContext(Pictures)
  const pictures = fileUrl && picturesOf(node)
  if (!pictures) return <p>{children}</p>
  return (
    <div className="my-3 first:mt-0 last:mb-0">
      <ShownRenders images={pictures.map((p) => ({ ...p, url: fileUrl(p.path) }))} onOpen={open} />
    </div>
  )
}

/** A picture inside a table cell, a list item or a line of text. */
function Picture({ src, alt }: ComponentProps<'img'> & ExtraProps): ReactElement {
  const { fileUrl, open } = useContext(Pictures)
  const [broken, setBroken] = useState<string | null>(null)
  const path = replyPicturePath(typeof src === 'string' ? src : undefined)
  const url = path && fileUrl?.(path)
  const label = alt || (path ? renderLabel(path) : 'Picture')
  if (!url || broken === url) return <span className="text-fg-muted">{label}</span>
  return (
    <Tip label={label}>
      <button
        type="button"
        data-render={path}
        data-label={label}
        aria-label={`Open render: ${label}`}
        onClick={() => open(path)}
        className="focus-ring inline-block max-w-full cursor-pointer overflow-hidden rounded-md border border-border-default bg-surface-viewer align-top transition-colors duration-(--dur-fast) can-hover:border-border-strong"
      >
        <img
          src={url}
          alt=""
          onError={() => setBroken(url)}
          className="h-36 w-auto max-w-full object-contain"
        />
      </button>
    </Tip>
  )
}

// constant, so a new callback never remounts the pictures or parses the reply again
const COMPONENTS: Components = { p: Paragraph, img: Picture }

/** An assistant's reply, with the renders it put between its words as pictures that open full size. */
export function ReplyProse({
  children,
  streaming = false,
  fileUrl,
  onOpenRenders
}: ReplyPicturesProps & { children: string; streaming?: boolean }): ReactElement {
  const root = useRef<HTMLDivElement>(null)
  const open = (path: string): void => {
    // read from the page: the pictures in reading order, without the ones that did not load
    const shown = root.current?.querySelectorAll<HTMLElement>('[data-render]') ?? []
    const labels = Object.fromEntries(
      Array.from(shown, ({ dataset }) => [dataset.render!, dataset.label!])
    )
    onOpenRenders?.(Object.keys(labels), path, labels)
  }
  return (
    <Pictures value={{ fileUrl, open }}>
      <div ref={root}>
        <Prose variant="chat" streaming={streaming} components={COMPONENTS}>
          {streaming ? withoutOpenPicture(children) : children}
        </Prose>
      </div>
    </Pictures>
  )
}
