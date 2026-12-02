// Settings › Hytale: installation root, patchline, Assets.zip, extra mod Asset Packs, and export destination.
import type { ReactElement } from 'react'
import {
  CircleCheck,
  CircleDashed,
  FolderPlus,
  PackagePlus,
  Trash2,
  TriangleAlert
} from 'lucide-react'
import type { Settings } from '@shared/api'
import { DEFAULT_HYTALE_PATCHLINE, HYTALE_PATCHLINE_LABELS } from '@shared/hytale'
import { Button } from '@/shared/ui/primitives/button'
import { IconButton } from '@/shared/ui/primitives/icon-button'
import { InlineNotice } from '@/shared/ui/feedback/Alert'
import { StatusBadge } from '@/shared/ui/status/StatusBadge'
import { SettingsPanel, SettingsRow } from '@/entities/settings/ui/Settings'
import { HytalePatchlineSelect } from '@/entities/settings/ui/HytalePatchlineSelect'
import { ExportDestinationPicker } from '@/entities/settings/ui/ExportDestinationPicker'
import { useAvailability } from '@/entities/availability/model/availability'
import {
  useDetected,
  useHytaleInstallations,
  useHytaleMods,
  useHytaleWorlds
} from '@/entities/settings/model/detected'
import { useLocations, useSaveSettings } from '@/entities/settings/model/save'
import { SettingInput } from './bits'
import { refreshHytaleState } from '../model/hytale'
import { pickPath } from '../model/pick'

export function Hytale({ settings }: { settings: Settings }): ReactElement {
  const availability = useAvailability()
  const requirements = availability.data?.requirements
  const detected = useDetected().data
  const found = useLocations()
  const save = useSaveSettings()
  const installations = useHytaleInstallations().data ?? []
  const worlds = useHytaleWorlds().data ?? []
  const modPacks = useHytaleMods().data ?? []

  const patchline = settings.patchline ?? DEFAULT_HYTALE_PATCHLINE
  const installed = installations.find((item) => item.patchline === patchline)
  const resolvedAssetsZip = settings.assetsZip || installed?.assetsZip || detected?.assetsZip || ''

  const addExtraPack = async (kind: 'folder' | 'file'): Promise<void> => {
    const picked = await pickPath(kind, detected?.mods || found.hytaleHome || '')
    if (!picked) return
    const next = [...settings.extraPacks]
    if (!next.includes(picked)) {
      next.push(picked)
      save.mutate({ extraPacks: next })
      refreshHytaleState()
    }
  }

  const removeExtraPack = (index: number): void => {
    const next = settings.extraPacks.filter((_, i) => i !== index)
    save.mutate({ extraPacks: next })
    refreshHytaleState()
  }

  const patchExport = (patch: Partial<Settings>): void => {
    save.mutate(patch)
    refreshHytaleState()
  }

  return (
    <div className="flex flex-col gap-6">
      <SettingsPanel title="Hytale installation & assets">
        <SettingsRow
          title={
            <span className="flex flex-wrap items-center gap-2">
              Hytale installation folder
              {found.hytaleHome ? (
                <StatusBadge tone="success" icon={CircleCheck}>
                  {settings.hytaleHome ? 'Configured' : 'Detected'}
                </StatusBadge>
              ) : (
                <StatusBadge tone="warning" icon={TriangleAlert}>
                  Not found
                </StatusBadge>
              )}
            </span>
          }
          detail="Root folder containing install/ and patchline.json. Leave empty to auto-detect."
          htmlFor="setting-hytaleHome"
        >
          <SettingInput
            setting="hytaleHome"
            value={settings.hytaleHome}
            placeholder={detected?.hytaleHome || 'D:\\Games\\Hytale'}
            browse="folder"
            onBlurOnly
          />
        </SettingsRow>

        <SettingsRow
          title="Default patchline"
          detail={
            installed
              ? `Found ${HYTALE_PATCHLINE_LABELS[patchline]} Assets.zip${installed.version ? ` (${installed.version})` : ''}.`
              : 'Used for new builds and Labs. Existing builds keep their own patchline.'
          }
        >
          <HytalePatchlineSelect
            value={patchline}
            onChange={(next) => {
              save.mutate({ patchline: next })
              refreshHytaleState()
            }}
          />
        </SettingsRow>

        <SettingsRow
          title={
            <span className="flex flex-wrap items-center gap-2">
              Assets.zip
              {resolvedAssetsZip ? (
                <StatusBadge tone="success" icon={CircleCheck}>
                  {settings.assetsZip ? 'Override' : 'Ready'}
                </StatusBadge>
              ) : (
                <StatusBadge tone="warning" icon={TriangleAlert}>
                  Missing
                </StatusBadge>
              )}
            </span>
          }
          detail="Optional override for vanilla Assets.zip. Leave empty to use the active patchline’s Assets.zip."
          htmlFor="setting-assetsZip"
        >
          <SettingInput
            setting="assetsZip"
            value={settings.assetsZip}
            placeholder={installed?.assetsZip || detected?.assetsZip || 'Not found automatically'}
            browse="file"
            onBlurOnly
          />
        </SettingsRow>

        <SettingsRow
          title={
            <span className="flex flex-wrap items-center gap-2">
              Cached render pack
              {requirements?.pack.ok ? (
                <StatusBadge tone="success" icon={CircleCheck}>
                  Ready
                </StatusBadge>
              ) : (
                <StatusBadge tone="neutral" icon={CircleDashed}>
                  Optional
                </StatusBadge>
              )}
            </span>
          }
          detail="Optional prebuilt slim render pack ZIP override. Leave empty to build automatically from Assets.zip."
          htmlFor="setting-pack"
        >
          <SettingInput
            setting="pack"
            value={settings.pack}
            placeholder={found.pack || 'Built automatically in cache'}
            browse="file"
            onBlurOnly
          />
        </SettingsRow>

        <SettingsRow
          title="Verify Hytale assets"
          detail="Checks or builds the slim render pack (~17 MB) and block catalog from Assets.zip + extra packs."
        >
          <Button variant="outline" onClick={refreshHytaleState}>
            Check assets
          </Button>
        </SettingsRow>
      </SettingsPanel>

      <SettingsPanel title="Extra Mod Asset Packs">
        <SettingsRow
          title="Layered custom Asset Packs"
          detail="Optional mod Asset Pack folders or ZIPs layered in order on top of vanilla Assets.zip."
          below={
            settings.extraPacks.length > 0 ? (
              <ul className="flex flex-col gap-2">
                {settings.extraPacks.map((packPath, index) => (
                  <li
                    key={`${packPath}-${index}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border-default bg-surface-sunken px-3 py-1.5"
                  >
                    <span className="min-w-0 flex-1 truncate font-mono text-sm text-fg">
                      {packPath}
                    </span>
                    <IconButton
                      label={`Remove ${packPath}`}
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => removeExtraPack(index)}
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </IconButton>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-fg-muted">
                No extra mod Asset Packs configured. Vanilla Hytale blocks and furniture are used.
              </p>
            )
          }
        >
          <Button variant="outline" onClick={() => void addExtraPack('folder')}>
            <FolderPlus className="size-4" aria-hidden />
            Add folder…
          </Button>
          <Button variant="outline" onClick={() => void addExtraPack('file')}>
            <PackagePlus className="size-4" aria-hidden />
            Add ZIP…
          </Button>
        </SettingsRow>
      </SettingsPanel>

      <SettingsPanel title="Export destination & game folders">
        <SettingsRow
          title={
            <span className="flex flex-wrap items-center gap-2">
              Default export destination
              {requirements?.export.ok ? (
                <StatusBadge tone="success" icon={CircleCheck}>
                  Ready
                </StatusBadge>
              ) : (
                <StatusBadge tone="warning" icon={TriangleAlert}>
                  Needed for Export
                </StatusBadge>
              )}
            </span>
          }
          detail="Where Ship copies finalized .prefab.json and .lpf builds by default. Can also be overridden per export."
          below={
            <ExportDestinationPicker
              value={{
                mode: settings.exportMode,
                worldPath: settings.exportWorld,
                modsDir: settings.exportModsDir,
                packName: settings.exportAssetPack,
                folderDir: settings.prefabs
              }}
              onChange={(p) =>
                patchExport({
                  ...(p.mode !== undefined ? { exportMode: p.mode } : {}),
                  ...(p.worldPath !== undefined ? { exportWorld: p.worldPath } : {}),
                  ...(p.modsDir !== undefined ? { exportModsDir: p.modsDir } : {}),
                  ...(p.packName !== undefined ? { exportAssetPack: p.packName } : {}),
                  ...(p.folderDir !== undefined ? { prefabs: p.folderDir } : {})
                })
              }
              worlds={worlds}
              modPacks={modPacks}
              detectedModsDir={detected?.mods ?? ''}
              defaultFolderDir={detected?.prefabs ?? ''}
              onPickWorld={() =>
                void pickPath('folder', settings.exportWorld || detected?.saves || '').then(
                  (picked) => picked && patchExport({ exportWorld: picked })
                )
              }
              onPickModsDir={() =>
                void pickPath('folder', settings.exportModsDir || detected?.mods || '').then(
                  (picked) => picked && patchExport({ exportModsDir: picked })
                )
              }
              onPickFolder={() =>
                void pickPath('folder', settings.prefabs || detected?.prefabs || '').then(
                  (picked) => picked && patchExport({ prefabs: picked })
                )
              }
            />
          }
        />

        <SettingsRow
          title="Saves folder override"
          detail="Optional. Leave empty to discover saves in UserData/Saves and data/<patchline>/Saves."
          htmlFor="setting-saves"
        >
          <SettingInput
            setting="saves"
            value={settings.saves}
            placeholder={detected?.saves || 'Detected automatically'}
            browse="folder"
            onBlurOnly
          />
        </SettingsRow>
      </SettingsPanel>

      {requirements?.pack && !requirements.pack.ok && (
        <InlineNotice tone="warning">{requirements.pack.detail}</InlineNotice>
      )}
    </div>
  )
}
