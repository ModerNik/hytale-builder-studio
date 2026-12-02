// What the Workspace screen does besides showing a build: report its state to the agent tools and delete a version.
import { useEffect } from 'react'
import { toast } from 'sonner'
import type { AppState } from '@shared/api'
import { studio } from '@/shared/api/studio'
import { errorText } from '@/entities/build/model/workspace'

/** MCP status(): what the workspace shows right now. */
export function useReportWorkspace(
  build: string,
  version: string | null,
  tab: AppState['tab'],
  pick: AppState['pick'],
  parts: AppState['parts']
): void {
  useEffect(() => {
    studio.app.report({ build, version, tab, pick, parts, review: null })
  }, [build, version, tab, pick, parts])
}

export const deleteVersion = (path: string, onDeleted: () => void): void =>
  void studio.builds.deleteVersion(path).then(onDeleted, (error) => toast.error(errorText(error)))
