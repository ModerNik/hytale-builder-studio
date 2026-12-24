// The updater as a settings row; shared by Settings › General and the Crashed page so a broken release can reach the fix.
import type { ReactElement } from 'react'
import { Button } from '@/shared/ui/primitives/button'
import { Progress } from '@/shared/ui/primitives/progress'
import { SettingsRow } from '@/entities/settings/ui/Settings'
import {
  checkForUpdates,
  installUpdate,
  releasesUrl,
  updateText,
  useUpdates
} from '../model/updates'

export function Updates(): ReactElement | null {
  const info = useUpdates()
  if (!info) return null
  const { state } = info
  return (
    <SettingsRow
      title="Updates"
      detail={`Version ${info.version} · ${updateText(state)}`}
      below={
        state.s === 'downloading' && (
          <Progress value={state.percent} aria-label={`Downloading ${state.version}`} />
        )
      }
    >
      {state.s === 'error' && (
        <Button asChild variant="ghost">
          <a href={releasesUrl} target="_blank" rel="noreferrer">
            Open GitHub Releases
          </a>
        </Button>
      )}
      {state.s === 'ready' ? (
        <Button variant="primary" onClick={installUpdate}>
          Restart to update
        </Button>
      ) : state.s !== 'off' ? (
        <Button
          variant="outline"
          disabled={state.s === 'downloading'}
          loading={state.s === 'checking'}
          onClick={checkForUpdates}
        >
          Check now
        </Button>
      ) : null}
    </SettingsRow>
  )
}
