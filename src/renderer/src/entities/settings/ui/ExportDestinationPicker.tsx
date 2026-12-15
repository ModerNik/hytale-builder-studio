// Reusable Hytale export destination selector (World Save prefabs/, Custom Asset Pack, or Custom folder).
// Domain-presentational only: takes props and callbacks, no IPC imports.
import type { KeyboardEvent, ReactElement } from 'react'
import { FolderOpen, Globe, Package } from 'lucide-react'
import type { HytaleExportMode, HytaleModPackTarget, HytaleWorldTarget } from '@shared/api'
import { cn } from '@/shared/lib/utils'
import { Badge } from '@/shared/ui/primitives/badge'
import { Button } from '@/shared/ui/primitives/button'
import { Field } from '@/shared/ui/primitives/field'
import { Input } from '@/shared/ui/primitives/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/shared/ui/primitives/select'

const MODES: readonly {
  id: HytaleExportMode
  label: string
  description: string
  icon: typeof Globe
}[] = [
  {
    id: 'world',
    label: 'World Save',
    description: 'Paste immediately in-game with Creative Paste Tool (E)',
    icon: Globe
  },
  {
    id: 'asset-pack',
    label: 'Asset Pack',
    description: 'Reusable pack under Mods/ with manifest.json',
    icon: Package
  },
  {
    id: 'folder',
    label: 'Custom folder',
    description: 'Copy finalized prefabs to any folder on disk',
    icon: FolderOpen
  }
]

export interface ExportDestinationValue {
  mode: HytaleExportMode
  worldPath: string
  modsDir: string
  packName: string
  folderDir: string
}

export function ExportDestinationPicker({
  value,
  onChange,
  worlds,
  modPacks,
  detectedModsDir = '',
  defaultFolderDir = '',
  buildSubfolder = '<Build>',
  disabled = false,
  onPickWorld,
  onPickModsDir,
  onPickFolder
}: {
  value: ExportDestinationValue
  onChange: (patch: Partial<ExportDestinationValue>) => void
  worlds: readonly HytaleWorldTarget[]
  modPacks: readonly HytaleModPackTarget[]
  detectedModsDir?: string
  defaultFolderDir?: string
  buildSubfolder?: string
  disabled?: boolean
  onPickWorld?: () => void
  onPickModsDir?: () => void
  onPickFolder?: () => void
}): ReactElement {
  const onModeKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    if (disabled) return
    let next = -1
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (index + 1) % MODES.length
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp')
      next = (index - 1 + MODES.length) % MODES.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = MODES.length - 1
    if (next < 0) return
    e.preventDefault()
    onChange({ mode: MODES[next].id })
    const buttons = e.currentTarget
      .closest('[role="radiogroup"]')
      ?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
    buttons?.[next]?.focus()
  }

  const effectiveModsDir = value.modsDir || detectedModsDir
  const effectiveFolder = value.folderDir || defaultFolderDir
  const knownWorld = worlds.some((w) => w.path === value.worldPath)

  const previewPath =
    value.mode === 'world'
      ? value.worldPath
        ? `${value.worldPath}\\prefabs\\${buildSubfolder}\\`
        : ''
      : value.mode === 'asset-pack'
        ? effectiveModsDir && value.packName.trim()
          ? `${effectiveModsDir}\\${value.packName.trim()}\\Server\\Prefabs\\${buildSubfolder}\\`
          : ''
        : effectiveFolder
          ? `${effectiveFolder}\\${buildSubfolder}\\`
          : ''

  return (
    <div className="flex flex-col gap-3">
      <div
        role="radiogroup"
        aria-label="Export destination type"
        className="grid grid-cols-1 gap-2 sm:grid-cols-3"
      >
        {MODES.map((m, index) => {
          const Icon = m.icon
          const selected = value.mode === m.id
          return (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              disabled={disabled}
              onClick={() => onChange({ mode: m.id })}
              onKeyDown={(e) => onModeKeyDown(e, index)}
              className={cn(
                'focus-ring flex flex-col items-start gap-1 rounded-lg border px-3 py-2 text-left transition-colors duration-fast ease-standard disabled:cursor-not-allowed disabled:opacity-50',
                selected
                  ? 'border-primary-solid bg-primary-subtle text-fg'
                  : 'border-border-default bg-surface-sunken text-fg-secondary can-hover:border-border-strong can-hover:text-fg'
              )}
            >
              <span className="flex items-center gap-1.5 text-sm font-medium">
                <Icon aria-hidden className="size-4 shrink-0" />
                <span>{m.label}</span>
              </span>
              <span className="text-xs text-fg-muted">{m.description}</span>
            </button>
          )
        })}
      </div>

      {value.mode === 'world' && (
        <Field
          label="Hytale world save"
          hint="Prefabs copied into <World>/prefabs/ appear immediately in Hytale’s Creative Paste Tool."
        >
          <div className="flex flex-wrap items-center gap-2">
            {worlds.length > 0 && (
              <Select
                value={knownWorld ? value.worldPath : ''}
                onValueChange={(worldPath) => onChange({ worldPath })}
                disabled={disabled}
              >
                <SelectTrigger aria-label="Choose Hytale world save" className="min-w-52 flex-1">
                  <SelectValue placeholder="Choose a detected world…" />
                </SelectTrigger>
                <SelectContent>
                  {worlds.map((w) => (
                    <SelectItem key={w.path} value={w.path}>
                      <span className="flex items-center gap-2">
                        <span>{w.name}</span>
                        <Badge variant="outline" className="text-2xs">
                          {w.patchline}
                        </Badge>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Input
              aria-label="Hytale world save folder path"
              value={value.worldPath}
              placeholder={
                worlds.length ? 'Or enter world folder path' : 'Path to Hytale world save folder'
              }
              className="min-w-0 flex-1 font-mono text-sm"
              spellCheck={false}
              disabled={disabled}
              onChange={(e) => onChange({ worldPath: e.target.value })}
            />
            {onPickWorld && (
              <Button variant="outline" disabled={disabled} onClick={onPickWorld}>
                Browse…
              </Button>
            )}
          </div>
        </Field>
      )}

      {value.mode === 'asset-pack' && (
        <div className="flex flex-col gap-3">
          <Field
            label="Asset Pack name"
            hint="Creates manifest.json automatically if this pack does not exist yet."
          >
            <div className="flex flex-wrap items-center gap-2">
              {modPacks.length > 0 && (
                <Select
                  value={modPacks.some((p) => p.name === value.packName) ? value.packName : ''}
                  onValueChange={(packName) => {
                    const matched = modPacks.find((p) => p.name === packName)
                    onChange({
                      packName,
                      ...(matched && !value.modsDir ? { modsDir: matched.modsDir } : {})
                    })
                  }}
                  disabled={disabled}
                >
                  <SelectTrigger aria-label="Choose existing asset pack" className="w-52">
                    <SelectValue placeholder="Existing packs…" />
                  </SelectTrigger>
                  <SelectContent>
                    {modPacks.map((p) => (
                      <SelectItem key={p.path} value={p.name}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <Input
                aria-label="Asset Pack name"
                value={value.packName}
                placeholder="e.g. MyBuilderStudioPrefabs"
                className="min-w-0 flex-1 font-mono text-sm"
                spellCheck={false}
                disabled={disabled}
                onChange={(e) => onChange({ packName: e.target.value })}
              />
            </div>
          </Field>
          <Field
            label="Hytale Mods folder"
            hint="Leave empty to use the detected Hytale Mods folder."
          >
            <div className="flex min-w-0 gap-2">
              <Input
                aria-label="Hytale Mods folder path"
                value={value.modsDir}
                placeholder={detectedModsDir || 'Path to Hytale Mods folder'}
                className="min-w-0 flex-1 font-mono text-sm"
                spellCheck={false}
                disabled={disabled}
                onChange={(e) => onChange({ modsDir: e.target.value })}
              />
              {onPickModsDir && (
                <Button variant="outline" disabled={disabled} onClick={onPickModsDir}>
                  Browse…
                </Button>
              )}
            </div>
          </Field>
        </div>
      )}

      {value.mode === 'folder' && (
        <Field
          label="Prefabs folder"
          hint="Leave empty to use Hytale Builder Studio’s default prefabs folder."
        >
          <div className="flex min-w-0 gap-2">
            <Input
              aria-label="Exported prefabs folder path"
              value={value.folderDir}
              placeholder={defaultFolderDir || 'Choose an export folder'}
              className="min-w-0 flex-1 font-mono text-sm"
              spellCheck={false}
              disabled={disabled}
              onChange={(e) => onChange({ folderDir: e.target.value })}
            />
            {onPickFolder && (
              <Button variant="outline" disabled={disabled} onClick={onPickFolder}>
                Browse…
              </Button>
            )}
          </div>
        </Field>
      )}

      {previewPath && (
        <p className="truncate font-mono text-xs text-fg-muted select-text">
          Target: {previewPath}
        </p>
      )}
    </div>
  )
}
