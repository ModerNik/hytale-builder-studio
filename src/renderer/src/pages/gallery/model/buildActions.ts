// What the Gallery's dialogs do: rename or delete a build, or reopen setup.
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { normalizeProjectName, projectNameIssue } from '@shared/project-name'
import { errorMessage } from '@/shared/ui/feedback/errors'
import { studio } from '@/shared/api/studio'
import { useRunOptions } from '@/entities/job/model/run'

/** No workspace yet: reopen first-run setup at the workspace step. */
export const openSetup = (): Promise<void> =>
  studio.setup
    .progress({ step: 'workspace', completed: false })
    .then(() => window.location.reload())

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the dialog reads all of it
export function useRenameBuild(
  build: { name: string; displayName: string },
  otherTakenDisplayNames: string[],
  onClose: () => void
) {
  const [to, setTo] = useState(build.displayName)
  const rename = useRunOptions((s) => s.rename)
  const clean = to.trim()
  const issue = projectNameIssue(clean)
  const otherTaken = new Set(otherTakenDisplayNames.map(normalizeProjectName))
  const error = issue
    ? issue
    : otherTaken.has(normalizeProjectName(clean))
      ? 'Taken. Pick another name.'
      : ''
  const [saving, setSaving] = useState(false)
  const submit = (): void => {
    if (error || saving) return
    if (clean === build.displayName) return onClose()
    setSaving(true)
    void studio.builds
      .rename(build.name, clean)
      .then(
        (now) => {
          if (now !== build.name) rename(build.name, now)
          onClose()
        },
        (e) => toast.error(errorMessage(e))
      )
      .finally(() => setSaving(false))
  }

  return { to, setTo, error, saving, submit }
}

/** Delete keeps the knowledge: the size of out/ for the confirm text, and the archive call. */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the dialog reads all of it
export function useDeleteBuild(name: string | null) {
  const size = useQuery({
    queryKey: ['outSize', name],
    queryFn: () => studio.builds.outSize(name!),
    enabled: !!name
  })
  const archive = (): Promise<unknown> =>
    studio.builds.archive(name!).then(
      (to) => toast.success(`Archived to ${to.replaceAll('/', '\\')}`),
      (e) => toast.error(errorMessage(e))
    )
  return { size, archive }
}
