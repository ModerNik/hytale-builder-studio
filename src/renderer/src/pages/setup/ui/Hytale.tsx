import type { ReactElement } from 'react'
import { CircleCheck, TriangleAlert } from 'lucide-react'
import { DEFAULT_HYTALE_PATCHLINE, HYTALE_PATCHLINE_LABELS } from '@shared/hytale'
import { Button } from '@/shared/ui/primitives/button'
import { Input } from '@/shared/ui/primitives/input'
import { StatusBadge } from '@/shared/ui/status/StatusBadge'
import { InlineNotice } from '@/shared/ui/feedback/Alert'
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
import { StepHeader, type StepProps } from './parts'
import { checkTextures, pickFile, pickFolder } from '../model/setup'

export function Hytale({ form, patch, act, save }: StepProps): ReactElement {
  const detected = useDetected().data
  const installations = useHytaleInstallations()
  const worlds = useHytaleWorlds().data ?? []
  const modPacks = useHytaleMods().data ?? []
  const available = installations.data ?? []
  const patchline = form.patchline ?? detected?.patchline ?? DEFAULT_HYTALE_PATCHLINE
  const installed = available.find((item) => item.patchline === patchline)
  const resolvedHome = form.hytaleHome || detected?.hytaleHome || ''
  const resolvedAssetsZip = form.assetsZip || installed?.assetsZip || detected?.assetsZip || ''
  const availability = useAvailability()

  const pickHytaleHome = (): Promise<void> =>
    act(async () => {
      const path = await pickFolder(resolvedHome)
      if (path) patch({ hytaleHome: path })
    })

  const pickAssetsZip = (): Promise<void> =>
    act(async () => {
      const path = await pickFile(resolvedAssetsZip)
      if (path) patch({ assetsZip: path })
    })

  return (
    <div className="flex flex-col gap-6">
      <StepHeader eyebrow="Step 4 of 6" title="Connect Hytale">
        Choose your Hytale installation, patchline, and where exported prefabs go. Hytale Builder
        Studio reads your game assets for block models, textures, and icons.
      </StepHeader>
      <SettingsPanel>
        <SettingsRow
          title={
            <span className="flex flex-wrap items-center gap-2">
              Hytale installation
              {!form.hytaleHome && detected?.hytaleHome && (
                <StatusBadge tone="success" icon={CircleCheck}>
                  Found automatically
                </StatusBadge>
              )}
            </span>
          }
          mono={!!resolvedHome}
          detail={
            resolvedHome ? (
              <span
                className={!form.hytaleHome && detected?.hytaleHome ? 'text-fg-muted' : 'text-fg'}
              >
                {resolvedHome}
              </span>
            ) : (
              'Not found automatically'
            )
          }
        >
          <Button
            variant="outline"
            aria-label="Change Hytale installation folder"
            onClick={pickHytaleHome}
          >
            {resolvedHome ? 'Change…' : 'Choose…'}
          </Button>
        </SettingsRow>
        <SettingsRow
          title="Default patchline"
          detail={
            installed
              ? `Found Hytale ${HYTALE_PATCHLINE_LABELS[patchline]} Assets.zip${installed.version ? ` (${installed.version})` : ''}.`
              : 'New builds start with this patchline.'
          }
        >
          <HytalePatchlineSelect
            value={patchline}
            onChange={(next) => patch({ patchline: next })}
          />
        </SettingsRow>
        <SettingsRow
          title={
            <span className="flex flex-wrap items-center gap-2">
              Assets.zip
              {resolvedAssetsZip ? (
                <StatusBadge tone="success" icon={CircleCheck}>
                  Detected
                </StatusBadge>
              ) : (
                <StatusBadge tone="warning" icon={TriangleAlert}>
                  Not found
                </StatusBadge>
              )}
            </span>
          }
          detail="Optional override. Leave empty to use the Assets.zip in your Hytale installation."
        >
          <Input
            aria-label="Hytale Assets.zip path"
            value={form.assetsZip}
            placeholder={installed?.assetsZip || detected?.assetsZip || 'Path to Assets.zip'}
            className="w-64 max-w-full font-mono text-sm"
            spellCheck={false}
            onChange={(e) => patch({ assetsZip: e.target.value })}
          />
          <Button variant="outline" onClick={pickAssetsZip}>
            {resolvedAssetsZip ? 'Change…' : 'Choose Assets.zip…'}
          </Button>
        </SettingsRow>
        <SettingsRow
          title="Export destination"
          detail="Choose a Hytale world save, a custom Asset Pack, or a folder for finalized prefabs."
          below={
            <ExportDestinationPicker
              value={{
                mode: form.exportMode,
                worldPath: form.exportWorld,
                modsDir: form.exportModsDir,
                packName: form.exportAssetPack,
                folderDir: form.prefabs
              }}
              onChange={(p) =>
                patch({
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
                act(async () => {
                  const path = await pickFolder(form.exportWorld || detected?.saves || '')
                  if (path) patch({ exportWorld: path })
                })
              }
              onPickModsDir={() =>
                act(async () => {
                  const path = await pickFolder(form.exportModsDir || detected?.mods || '')
                  if (path) patch({ exportModsDir: path })
                })
              }
              onPickFolder={() =>
                act(async () => {
                  const path = await pickFolder(form.prefabs || detected?.prefabs || '')
                  if (path) patch({ prefabs: path })
                })
              }
            />
          }
        />
      </SettingsPanel>
      <p className="text-sm text-fg-secondary">
        Game assets are optional during setup. Connect Hytale whenever you want the 3D view and
        block catalog.
      </p>
      <Button
        variant="outline"
        className="self-start"
        onClick={() => act(() => checkTextures(save))}
      >
        Check Hytale assets
      </Button>
      {availability.data && (
        <InlineNotice tone={availability.data.requirements.pack.ok ? 'success' : 'warning'}>
          {availability.data.requirements.pack.ok
            ? `Hytale ${HYTALE_PATCHLINE_LABELS[patchline]} assets are ready.`
            : `Hytale ${HYTALE_PATCHLINE_LABELS[patchline]} assets are not set up yet. You can continue and configure them later for the 3D view.`}
        </InlineNotice>
      )}
    </div>
  )
}
