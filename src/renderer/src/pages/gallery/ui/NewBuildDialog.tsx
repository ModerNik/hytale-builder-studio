import type { ReactElement } from 'react'
import { PROJECT_NAME_MAX_LENGTH } from '@shared/constants'
import { Button } from '@/shared/ui/primitives/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/shared/ui/primitives/dialog'
import { Field } from '@/shared/ui/primitives/field'
import { Input } from '@/shared/ui/primitives/input'
import { SchematicFileField } from '@/features/import-schematic/ui/ImportSchematic'
import { HytalePatchlineSelect } from '@/entities/settings/ui/HytalePatchlineSelect'
import { useNewBuild } from '../model/newBuild'

export function NewBuildDialog({
  open,
  onOpenChange,
  takenDisplayNames,
  takenFolders
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  takenDisplayNames: string[]
  takenFolders: string[]
}): ReactElement {
  const {
    name,
    setName,
    busy,
    failure,
    patchline,
    setSelectedPatchline,
    file,
    folder,
    rule,
    create,
    close
  } = useNewBuild(takenDisplayNames, takenFolders, onOpenChange)
  const locked = busy || file.choosing
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !locked && close()}>
      <DialogContent showCloseButton={!locked} phone="sheet">
        <DialogHeader>
          <DialogTitle>New build</DialogTitle>
          <DialogDescription>
            A starter generator, design log and README in your workspace.
          </DialogDescription>
        </DialogHeader>
        <form
          id="new-build"
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            const form = e.currentTarget
            void create().then((ok) => ok || form.querySelector('input')?.focus())
          }}
        >
          <Field
            label="Project name"
            hint={
              <>
                Up to {PROJECT_NAME_MAX_LENGTH} characters. Spaces, numbers and symbols are allowed.
                {folder && (
                  <>
                    {' '}
                    Creates <span className="font-mono">builds\{folder}\</span> with build.py,
                    DESIGN.md and a README.
                  </>
                )}
              </>
            }
            error={rule || failure || undefined}
          >
            <Input
              autoFocus
              value={name}
              disabled={busy}
              placeholder="Harbor Lighthouse #2"
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field
            label="Hytale patchline"
            hint="New versions from this build use this Hytale patchline."
          >
            <HytalePatchlineSelect
              value={patchline}
              disabled={busy || file.choosing}
              onChange={(next) => {
                file.clear()
                setSelectedPatchline(next)
              }}
            />
          </Field>
          <SchematicFileField file={file} optional disabled={busy} />
        </form>
        <DialogFooter>
          <Button variant="ghost" disabled={locked} onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form="new-build" variant="primary" loading={locked}>
            {busy ? 'Creating…' : 'Create build'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
