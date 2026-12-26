import { useState, type ReactElement } from 'react'
import { Copy } from 'lucide-react'
import { toast } from 'sonner'
import { buildUrl } from '@/shared/lib/urls'
import { Lightbox } from '@/shared/ui/data/Lightbox'
import { Button } from '@/shared/ui/primitives/button'
import { renderLabel } from '@/entities/build/model/workspace'
import { copyUrlImageToClipboard, useSheetViewerPaths } from '../model/useRenderExport'
import { useSheetViewer, type SheetViewerItem } from '../model/store'

/** Mounted once in Shell: the renders the user opened from the chat, a menu or a shortcut. */
export function SheetViewerHost(): ReactElement | null {
  const open = useSheetViewer((s) => s.open)
  const item = useSheetViewer((s) => s.item)
  const close = useSheetViewer((s) => s.closeSheet)
  const [turned, setTurned] = useState<{ item: SheetViewerItem; index: number } | null>(null)
  const paths = useSheetViewerPaths()
  if (!item) return null
  return (
    <Lightbox
      items={paths.map((path) => ({
        src: buildUrl(path, item.mtime ?? 0),
        name: `${item.build} · ${item.labels?.[path] ?? renderLabel(path)}`,
        meta: path.split('/out/').pop()
      }))}
      index={
        turned?.item === item ? turned.index : Math.max(0, item.group?.indexOf(item.path) ?? 0)
      }
      onIndexChange={(index) => setTurned({ item, index })}
      open={open}
      onOpenChange={(next) => !next && close()}
      actions={({ src }) => (
        <Button
          size="sm"
          variant="outline"
          onClick={() => void copyUrlImageToClipboard(src).catch((e) => toast.error(String(e)))}
        >
          <Copy aria-hidden />
          Copy image
        </Button>
      )}
    />
  )
}
