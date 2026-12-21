import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { normalizeProjectName, projectNameIssue, slugFromProjectName } from '@shared/project-name'
import { DEFAULT_HYTALE_PATCHLINE, type HytalePatchline } from '@shared/hytale'
import { errorMessage } from '@/shared/ui/feedback/errors'
import { studio } from '@/shared/api/studio'
import { useSettings } from '@/entities/settings/model/settings'
import { commitSchematic, useSchematicFile } from '@/features/import-schematic/model/schematic'
import { nameFromFile } from './buildName'

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the dialog reads all of it
export function useNewBuild(
  takenDisplayNames: string[],
  takenFolders: string[],
  onOpenChange: (open: boolean) => void
) {
  const navigate = useNavigate()
  const [name, setNameValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const settings = useSettings()
  const defaultPatchline = settings.data?.patchline ?? DEFAULT_HYTALE_PATCHLINE
  const [selectedPatchline, setSelectedPatchline] = useState<HytalePatchline | null>(null)
  const patchline = selectedPatchline ?? defaultPatchline
  const schematic = useSchematicFile(undefined, patchline)
  // a chosen file names the build when the name is still empty
  const file = {
    ...schematic,
    choose: async () => {
      const next = await schematic.choose()
      if (next) setNameValue((current) => current || nameFromFile(next.name, takenDisplayNames))
      return next
    }
  }
  const setName = (next: string): void => {
    setNameValue(next)
    setFailure('')
  }
  const takenSet = new Set(takenDisplayNames.map(normalizeProjectName))
  const clean = name.trim()
  const issue = projectNameIssue(clean)
  const rule = !name
    ? ''
    : issue ||
      (takenSet.has(normalizeProjectName(clean)) ? `“${clean}” is taken. Pick another.` : '')
  const folder = !issue && !rule ? slugFromProjectName(clean, takenFolders) : ''
  /** False when the name needs fixing: the dialog moves focus to it. */
  const create = async (): Promise<boolean> => {
    if (busy || file.choosing) return true
    if (!name.trim()) setFailure('Enter a project name.')
    if (issue || rule) return false
    setBusy(true)
    setFailure('')
    try {
      const created = file.source
        ? (await commitSchematic({ id: file.source.id, name: clean })).build
        : await studio.builds.create(clean, patchline)
      file.clear()
      setSelectedPatchline(null)
      onOpenChange(false)
      setNameValue('')
      await navigate({ to: '/build/$name', params: { name: created } })
    } catch (e) {
      setFailure(errorMessage(e))
    } finally {
      setBusy(false)
    }
    return true
  }
  const close = (): void => {
    file.clear()
    setSelectedPatchline(null)
    setFailure('')
    onOpenChange(false)
  }

  return {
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
  }
}
