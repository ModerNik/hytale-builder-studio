import { useState, type ReactElement } from 'react'
import { CircleCheck, KeyRound } from 'lucide-react'
import { Button } from '@/shared/ui/primitives/button'
import { Input } from '@/shared/ui/primitives/input'
import { InlineNotice } from '@/shared/ui/feedback/Alert'
import {
  CopySnippet,
  SettingsPanel,
  SettingsRow,
  SettingsSection
} from '@/entities/settings/ui/Settings'
import { StatusBadge } from '@/shared/ui/status/StatusBadge'
import { MCP_URL } from '@shared/constants'
import { HytalePatchlineSelect } from '@/entities/settings/ui/HytalePatchlineSelect'
import {
  ExportDestinationPicker,
  type ExportDestinationValue
} from '@/entities/settings/ui/ExportDestinationPicker'
import type { HytalePatchline } from '@shared/hytale'
import { Cell, Narrow, Sub, Touch } from '../composites-demo'

export const meta = { group: 'Settings', title: 'Settings layout' }

const DEMO_WORLDS = [
  {
    name: 'creative 1.0.0',
    path: 'D:\\Games\\Hytale\\UserData\\Saves\\creative 1.0.0',
    patchline: 'release' as const
  },
  {
    name: 'Orbis Sandbox',
    path: 'D:\\Games\\Hytale\\data\\pre-release\\Saves\\Orbis Sandbox',
    patchline: 'pre-release' as const
  }
]
const DEMO_MODS = [
  {
    name: 'MyPrefabsPack',
    path: 'D:\\Games\\Hytale\\UserData\\Mods\\MyPrefabsPack',
    hasManifest: true,
    modsDir: 'D:\\Games\\Hytale\\UserData\\Mods'
  }
]

function Demo({ p }: { p: string }): ReactElement {
  const [patchline, setPatchline] = useState<HytalePatchline>('release')
  const [dest, setDest] = useState<ExportDestinationValue>({
    mode: 'world',
    worldPath: DEMO_WORLDS[0].path,
    modsDir: 'D:\\Games\\Hytale\\UserData\\Mods',
    packName: 'MyPrefabsPack',
    folderDir: ''
  })
  return (
    <SettingsSection
      id={`${p}-hytale`}
      title="Hytale"
      lead="Choose the Hytale installation, patchline, mod asset packs and export destination."
    >
      <SettingsPanel>
        <SettingsRow
          title="Default patchline"
          detail="New builds and Labs use this Hytale patchline unless you choose another."
        >
          <HytalePatchlineSelect value={patchline} onChange={setPatchline} />
        </SettingsRow>
        <SettingsRow title="Hytale installation" detail="D:\\Games\\Hytale" mono>
          <Button variant="outline">Change…</Button>
        </SettingsRow>
        <SettingsRow
          title="Assets.zip"
          detail="D:\\Games\\Hytale\\install\\release\\package\\game\\latest\\Assets.zip"
          mono
        >
          <StatusBadge tone="success" icon={CircleCheck}>
            Ready
          </StatusBadge>
        </SettingsRow>
        <SettingsRow
          title="Export destination"
          detail="Where finalized .prefab.json and .lpf builds are copied."
          below={
            <ExportDestinationPicker
              value={dest}
              onChange={(patch) => setDest((cur) => ({ ...cur, ...patch }))}
              worlds={DEMO_WORLDS}
              modPacks={DEMO_MODS}
              detectedModsDir="D:\\Games\\Hytale\\UserData\\Mods"
              defaultFolderDir="C:\\Users\\you\\AppData\\Roaming\\hytale-builder-studio\\prefabs"
              buildSubfolder="OrbisTavern"
            />
          }
        />
        <SettingsRow
          title="Hytale assets"
          detail="No Hytale Assets.zip found."
          below={
            <InlineNotice tone="warning">
              Not set: 3D view textures stay unavailable until Assets.zip is linked.
            </InlineNotice>
          }
        >
          <Input
            id={`${p}-assets-zip`}
            placeholder="D:\\Games\\Hytale\\install\\release\\package\\game\\latest\\Assets.zip"
            className="h-(--density-control) w-72 max-w-full font-mono text-sm"
          />
          <Button variant="outline" className="h-(--density-control)">
            Browse…
          </Button>
        </SettingsRow>
        <SettingsRow title="Codex" detail="Sign in with ChatGPT opens your browser." disabled>
          <StatusBadge tone="warning" icon={KeyRound}>
            Sign-in needed
          </StatusBadge>
        </SettingsRow>
      </SettingsPanel>
      <SettingsPanel title="External agents">
        <SettingsRow
          title="Companion server"
          detail="Connect Claude Code or Codex running in your own terminal."
          below={
            <CopySnippet
              label="MCP command"
              code={`claude mcp add --transport http studio ${MCP_URL}`}
            />
          }
        />
        <SettingsRow
          title=".mcp.json"
          below={
            <CopySnippet
              label="MCP config"
              code={JSON.stringify(
                { mcpServers: { studio: { type: 'http', url: MCP_URL } } },
                null,
                2
              )}
            />
          }
        />
      </SettingsPanel>
    </SettingsSection>
  )
}

export default function SettingsLayout(): ReactElement {
  return (
    <div>
      <Sub title="Default">
        <Cell label="Default">
          <Demo p="default" />
        </Cell>
      </Sub>
      <Sub title="Narrow">
        <Narrow>
          <Demo p="narrow" />
        </Narrow>
      </Sub>
      <Sub title="Touch">
        <Touch>
          <Demo p="touch" />
        </Touch>
      </Sub>
    </div>
  )
}
