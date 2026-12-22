import { useState, type ReactElement } from 'react'
import { BlockPicker } from '@/entities/block/ui/BlockPicker'
import { BlockStateEditor, type BlockInspectorValue } from '@/entities/block/ui/BlockStateEditor'
import { BlockTile } from '@/entities/block/ui/BlockTile'
import { useBlockColor } from '@/entities/build/model/blocks'
import type { BlockInfo, FluidInfo, HitboxBox } from '@/entities/block/model/registry'
import { Guidance, Specimen, Specimens } from '../specimen'

export const meta = { group: 'Editor', title: 'Block picker' }

const mk = (id: string, label: string, extra: Partial<BlockInfo> = {}): BlockInfo => ({
  id,
  label,
  props: [],
  defaults: {},
  baseId: id,
  stateName: null,
  drawType: 'Cube',
  opacity: 'Solid',
  variantRotation: 'None',
  flipType: 'Symmetric',
  hitboxType: 'Full',
  categories: ['Blocks.Rocks'],
  states: [],
  ...extra
})

const STAIRS: BlockInfo = mk('Wood_Hardwood_Stairs', 'Wood Hardwood Stairs', {
  drawType: 'Model',
  variantRotation: 'UpDownNESW',
  categories: ['Blocks.Wood'],
  set: 'Wood_Hardwood',
  states: ['Corner_Left', 'Corner_Right', 'Inverted_Corner_Left', 'Inverted_Corner_Right']
})

const DOOR: BlockInfo = mk('Furniture_Tavern_Door', 'Furniture Tavern Door', {
  drawType: 'Model',
  variantRotation: 'NESW',
  hitboxType: 'Door_1x2',
  categories: ['Furniture.Doors'],
  set: 'Furniture_Tavern',
  states: ['OpenDoorOut', 'OpenDoorIn']
})

const BEAM: BlockInfo = mk('Wood_Hardwood_Beam', 'Wood Hardwood Beam', {
  drawType: 'Model',
  variantRotation: 'Pipe',
  categories: ['Blocks.Wood'],
  set: 'Wood_Hardwood'
})

const BLOCKS: BlockInfo[] = [
  mk('Rock_Stone', 'Rock Stone', { set: 'Rock_Stone' }),
  mk('Rock_Stone_Brick', 'Rock Stone Brick', { set: 'Rock_Stone_Brick' }),
  mk('Rock_Stone_Cobble', 'Rock Stone Cobble', { set: 'Rock_Stone' }),
  mk('Wood_Hardwood_Planks', 'Wood Hardwood Planks', {
    categories: ['Blocks.Wood'],
    set: 'Wood_Hardwood'
  }),
  STAIRS,
  BEAM,
  mk('Wood_Hardwood_Roof', 'Wood Hardwood Roof', {
    drawType: 'Model',
    variantRotation: 'NESW',
    categories: ['Blocks.Wood'],
    set: 'Wood_Hardwood'
  }),
  mk('Wood_Hardwood_Half', 'Wood Hardwood Half', {
    drawType: 'Model',
    variantRotation: 'UpDown',
    categories: ['Blocks.Wood'],
    set: 'Wood_Hardwood'
  }),
  mk('Rock_Stone_Wall', 'Rock Stone Wall', { drawType: 'Model', variantRotation: 'Wall' }),
  mk('Wood_Hardwood_Fence', 'Wood Hardwood Fence', {
    drawType: 'Model',
    categories: ['Blocks.Wood']
  }),
  DOOR,
  mk('Furniture_Tavern_Lamp', 'Furniture Tavern Lamp', {
    drawType: 'Model',
    categories: ['Furniture.Lighting'],
    set: 'Furniture_Tavern',
    states: ['On', 'Off']
  }),
  mk('Cloth_Block_Wool_Red', 'Cloth Block Wool Red', { categories: ['Blocks.Cloth'] }),
  mk('Plant_Grass_Lush', 'Plant Grass Lush', { drawType: 'Model', categories: ['Blocks.Plants'] }),
  mk('Soil_Grass', 'Soil Grass', { categories: ['Blocks.Soils'] }),
  mk('Editor_Marker', 'Editor Marker', { categories: ['Tool.TechnicalBlocks'] })
]

const FLUIDS: FluidInfo[] = [
  { id: 'Water_Source', label: 'Water Source', maxLevel: 1 },
  { id: 'Water', label: 'Water', maxLevel: 8 },
  { id: 'Lava_Source', label: 'Lava Source', maxLevel: 1 },
  { id: 'Fire', label: 'Fire', maxLevel: 8 }
]

const HITBOXES: Record<string, HitboxBox[]> = {
  Full: [[0, 0, 0, 1, 1, 1]],
  Door_1x2: [[0, 0, 0, 1, 2, 0.25]]
}

export default function BlockPickerSection(): ReactElement {
  const color = useBlockColor()
  const [picked, setPicked] = useState<BlockInfo>(STAIRS)
  const [inspector, setInspector] = useState<BlockInspectorValue>({
    state: 'default',
    rot: 1,
    fluid: null
  })
  const [star, setStar] = useState(false)
  const [recent, setRecent] = useState(['Wood_Hardwood_Stairs', 'Rock_Stone_Brick'])
  const none = (): undefined => undefined
  return (
    <div className="flex flex-col gap-6">
      <Specimens title="Block tile">
        <Specimen label="rest">
          <BlockTile label="Rock Stone Brick" color={color('Rock_Stone_Brick')} />
        </Specimen>
        <Specimen label="selected">
          <BlockTile label="Wood Hardwood Planks" color={color('Wood_Hardwood_Planks')} selected />
        </Specimen>
        <Specimen label="no color known">
          <BlockTile label="Editor Marker" />
        </Specimen>
        <Specimen label="removable (hover)">
          <BlockTile
            label="Rock Stone Brick"
            color={color('Rock_Stone_Brick')}
            onRemove={() => {}}
          />
        </Specimen>
      </Specimens>
      <Specimens>
        <Specimen label="Block picker, in a 300px dock" className="w-[18.75rem] max-w-full">
          <BlockPicker
            blocks={BLOCKS}
            recent={recent}
            starred={star ? [picked.id] : []}
            value={picked.id}
            onChange={(b) => {
              setPicked(b)
              setInspector({ state: 'default', rot: 0, fluid: null })
            }}
            onForget={(id) => setRecent((r) => r.filter((x) => x !== id))}
            onClearRecent={() => setRecent([])}
            icon={none}
            color={color}
            className="w-full"
          />
        </Specimen>
        <Specimen label="Hytale Block Inspector" className="w-[18.75rem] max-w-full">
          <BlockStateEditor
            block={picked}
            value={inspector}
            onChange={setInspector}
            fluids={FLUIDS}
            hitboxes={HITBOXES}
            color={color(picked.id)}
            favorite={star}
            onFavorite={() => setStar((s) => !s)}
            className="w-full"
          />
        </Specimen>
        <Specimen label="Multi-block door & pipe beam" className="w-[18.75rem] max-w-full">
          <div className="flex w-full flex-col gap-6">
            <BlockStateEditor
              block={DOOR}
              value={{ state: 'OpenDoorOut', rot: 2, fluid: null }}
              onChange={() => {}}
              fluids={FLUIDS}
              hitboxes={HITBOXES}
              color={color(DOOR.id)}
              favorite
              onFavorite={() => {}}
            />
            <BlockStateEditor
              block={BEAM}
              value={{ state: 'default', rot: 4, fluid: { name: 'Water', level: 4 } }}
              onChange={() => {}}
              fluids={FLUIDS}
              hitboxes={HITBOXES}
              color={color(BEAM.id)}
              favorite={false}
              onFavorite={() => {}}
            />
          </div>
        </Specimen>
      </Specimens>
      <Guidance>
        In the app, tiles show native Hytale item icons via hypack://icon/ with WebGL snapshots for
        custom states and rotations, or measured colors without a pack. Namespace chips pick one at
        a time, with a subcategory dropdown for Blocks, Furniture, Items and Tools, and search looks
        only inside the chosen namespace (ids, sets and categories). Variant takes any number of
        shapes, Sort reorders every list but Recent. Recent tiles show a × on hover and Delete
        removes the focused one. Starred stays empty until you star the block in the state editor.
        The grid is one tab stop: arrow keys move through it.
      </Guidance>
    </div>
  )
}
