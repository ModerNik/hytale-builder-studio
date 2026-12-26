// Export: one button builds the prefab and saves it to the destination (model/useExport.ts). Format and
// destination (World Save / Asset Pack / Custom folder) sit under Options.
import { useState, type KeyboardEvent, type ReactElement } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { Camera, ChevronDown, FolderOpen, Rocket, RotateCcw } from 'lucide-react'
import { EXPORT_FORMAT_INFO, HYTALE_PATCHLINE_LABELS, type ExportFormat } from '@shared/hytale'
import { cn } from '@/shared/lib/utils'
import { ExportDestinationPicker } from '@/entities/settings/ui/ExportDestinationPicker'
import { Button } from '@/shared/ui/primitives/button'
import { Badge } from '@/shared/ui/primitives/badge'
import { Card } from '@/shared/ui/primitives/card'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger
} from '@/shared/ui/primitives/collapsible'
import { Skeleton } from '@/shared/ui/primitives/skeleton'
import { Alert } from '@/shared/ui/feedback/Alert'
import { PageHeader } from '@/shared/ui/layout/PageHeader'
import { LogViewer } from '@/shared/ui/code/LogViewer'
import { JobStageIndicator } from '@/shared/ui/status/JobStageIndicator'
import { EXPORT_STAGES } from '../model/ship'
import { useExport } from '../model/useExport'
import { openRenderStudio } from '@/features/render-studio/model/store'

export function Ship(): ReactElement {
  const { name } = useParams({ from: '/build/$name/ship' })
  return <Export key={name} name={name} />
}

function FormatSelector({
  formats,
  value,
  disabled,
  onChange
}: {
  formats: readonly ExportFormat[]
  value: ExportFormat
  disabled: boolean
  onChange: (format: ExportFormat) => void
}): ReactElement {
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    if (disabled || formats.length <= 1) return
    let next = -1
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (index + 1) % formats.length
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp')
      next = (index - 1 + formats.length) % formats.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = formats.length - 1
    if (next < 0) return
    e.preventDefault()
    onChange(formats[next])
    const buttons = e.currentTarget
      .closest('[role="radiogroup"]')
      ?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
    buttons?.[next]?.focus()
  }

  return (
    <div role="radiogroup" aria-label="Export format" className="flex flex-wrap gap-2">
      {formats.map((id, index) => {
        const info = EXPORT_FORMAT_INFO[id]
        const selected = id === value
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(id)}
            onKeyDown={(e) => onKeyDown(e, index)}
            className={cn(
              'focus-ring flex min-w-40 flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors duration-fast ease-standard disabled:cursor-not-allowed disabled:opacity-50',
              selected
                ? 'border-primary-solid bg-primary-subtle text-fg'
                : 'border-border-default bg-surface-sunken text-fg-secondary can-hover:border-border-strong can-hover:text-fg'
            )}
          >
            <span className="flex items-baseline gap-1.5 text-sm font-medium">
              <span className="font-mono">{info.extension}</span>
              <span>{info.label}</span>
            </span>
            <span className="text-xs text-fg-muted">{info.description}</span>
          </button>
        )
      })}
    </div>
  )
}

function Export({ name }: { name: string }): ReactElement {
  const {
    build,
    loading,
    patchline,
    supportedFormats,
    format,
    setFormat,
    worlds,
    modPacks,
    detectedModsDir,
    defaultFolderDir,
    destinationValue,
    resolvedDestination,
    destinationText,
    isCustomDestination,
    updateDestination,
    resetDestination,
    pickWorldDir,
    pickModsDir,
    pickFolderDir,
    busy,
    running,
    stage,
    saving,
    log,
    error,
    outcome,
    exportBuild,
    cancelExport,
    revealExported
  } = useExport(name)
  const [optionsOpen, setOptionsOpen] = useState(false)

  if (!build || loading) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-6" aria-busy="true">
        <Skeleton className="h-7 w-32" />
        <Skeleton className="h-48 w-full rounded-2xl" />
      </div>
    )
  }

  const displayName = build.displayName || name
  const patchlineLabel = HYTALE_PATCHLINE_LABELS[patchline]

  return (
    <div className="flex h-full min-w-0 flex-col overflow-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-6 sm:px-6">
        <PageHeader
          title="Export"
          description={`Builds ${displayName} and saves the Hytale prefab to your destination. The export is also logged in DESIGN.md and committed to Git.`}
        />

        <Card className="gap-4 p-5">
          {running ? (
            <JobStageIndicator
              title="Export"
              stages={EXPORT_STAGES}
              current={stage}
              state="running"
              onStop={saving ? undefined : () => void cancelExport()}
            />
          ) : (
            <Collapsible open={optionsOpen || !resolvedDestination} onOpenChange={setOptionsOpen}>
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-[1_1_16rem]">
                  <p className="font-medium">
                    {EXPORT_FORMAT_INFO[format].label}{' '}
                    <span className="font-mono text-sm text-fg-secondary">
                      {EXPORT_FORMAT_INFO[format].extension}
                    </span>
                  </p>
                  <p className="font-mono text-sm wrap-anywhere text-fg-muted">{destinationText}</p>
                </div>
                {resolvedDestination && (
                  <CollapsibleTrigger asChild>
                    <Button variant="ghost">
                      Options
                      <ChevronDown
                        aria-hidden="true"
                        className={cn(
                          'transition-transform duration-fast',
                          optionsOpen && 'rotate-180'
                        )}
                      />
                    </Button>
                  </CollapsibleTrigger>
                )}
                <Button
                  variant="primary"
                  disabled={busy || !resolvedDestination}
                  onClick={() => void exportBuild()}
                >
                  <Rocket aria-hidden="true" />
                  {outcome ? 'Export again' : 'Export build'}
                </Button>
              </div>
              <CollapsibleContent className="mt-4 flex flex-col gap-4 border-t border-border-subtle pt-4">
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-fg-secondary">Export format</span>
                    <Badge variant="outline" className="font-mono">
                      Target: Hytale {patchlineLabel}
                    </Badge>
                  </div>
                  <FormatSelector
                    formats={supportedFormats}
                    value={format}
                    disabled={busy}
                    onChange={setFormat}
                  />
                </div>

                <div className="flex flex-col gap-2 border-t border-border-subtle pt-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-fg-secondary">
                      Export destination
                    </span>
                    {isCustomDestination && (
                      <Button size="xs" variant="ghost" disabled={busy} onClick={resetDestination}>
                        <RotateCcw aria-hidden="true" /> Reset to default
                      </Button>
                    )}
                  </div>
                  <ExportDestinationPicker
                    value={destinationValue}
                    onChange={(patch) => {
                      // a first valid path would otherwise close the panel mid-typing
                      setOptionsOpen(true)
                      updateDestination(patch)
                    }}
                    worlds={worlds}
                    modPacks={modPacks}
                    detectedModsDir={detectedModsDir}
                    defaultFolderDir={defaultFolderDir}
                    buildSubfolder={displayName}
                    disabled={busy}
                    onPickWorld={() => pickWorldDir()}
                    onPickModsDir={() => pickModsDir()}
                    onPickFolder={() => pickFolderDir()}
                  />
                  {!resolvedDestination && (
                    <p className="text-sm text-warning-text">
                      Choose a destination above, or set a default in{' '}
                      <Link
                        to="/settings"
                        search={{ section: 'hytale' }}
                        className="text-primary-text underline-offset-4 can-hover:hover:underline"
                      >
                        Settings › Hytale
                      </Link>
                      .
                    </p>
                  )}
                </div>
              </CollapsibleContent>
            </Collapsible>
          )}
        </Card>

        {error && (
          <>
            <Alert tone="danger" title="Export failed">
              {error}
            </Alert>
            {log.length > 0 && <LogViewer lines={log} label="Export log" height="h-72" />}
          </>
        )}

        {outcome && (
          <Alert
            tone={outcome.recordWarning ? 'warning' : 'success'}
            title={`Exported ${outcome.fileName}`}
            action={
              <>
                <Button size="sm" variant="outline" onClick={() => revealExported()}>
                  <FolderOpen aria-hidden="true" /> Show in folder
                </Button>
                <Button size="sm" variant="outline" asChild>
                  <Link to="/build/$name/log" params={{ name }}>
                    Open Design log
                  </Link>
                </Button>
              </>
            }
          >
            <p className="font-mono text-sm tabular-nums">
              {outcome.shape.join(' × ')} · paste at {outcome.paste.join(', ')}
            </p>
            {outcome.lintCount > 0 && (
              <p className="mt-1 text-sm text-warning-text">
                Lint suggestions: {outcome.lintSummary}. See the Checks tab in the workspace.
              </p>
            )}
            {outcome.exportMode === 'world' && (
              <p className="mt-1 text-sm text-fg-secondary">
                Ready in Hytale: open this world and paste with the Creative Paste Tool (E).
              </p>
            )}
            {outcome.exportMode === 'asset-pack' && (
              <p className="mt-1 text-sm text-fg-secondary">
                Saved to your Asset Pack under Server/Prefabs/ (manifest.json verified).
              </p>
            )}
            {outcome.recordWarning && (
              <p className="mt-1 text-sm text-warning-text">
                Prefab saved, but DESIGN.md / Git step reported: {outcome.recordWarning}
              </p>
            )}
          </Alert>
        )}

        <Card className="flex-row flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-medium text-fg">Showcase images</h2>
            <p className="text-sm text-fg-muted">
              {build.versions.length
                ? 'Export high-resolution PNG, WebP, or JPEG renders and multi-angle contact sheets.'
                : 'Generate a draft first to render showcase images.'}
            </p>
          </div>
          <Button
            variant="outline"
            disabled={!build.versions.length}
            onClick={() => openRenderStudio({ build: name })}
          >
            <Camera aria-hidden="true" /> Render images…
          </Button>
        </Card>
      </div>
    </div>
  )
}
