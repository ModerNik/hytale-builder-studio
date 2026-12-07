import { describe, expect, it } from 'vitest'
import {
  filterBlocks,
  formatHytaleSelection,
  namespaceOf,
  parseHytaleSelection,
  shapeOf,
  subcategoriesFor,
  type BlockInfo
} from './registry'
import { recentIds } from './recent'

const mk = (id: string, extra: Partial<BlockInfo> = {}): BlockInfo => ({
  id,
  label: id.replace(/_/g, ' '),
  props: [],
  defaults: {},
  baseId: id,
  stateName: null,
  drawType: 'Cube',
  opacity: 'Solid',
  variantRotation: 'None',
  flipType: 'Symmetric',
  categories: ['Blocks.Rocks'],
  states: [],
  ...extra
})

describe('Hytale namespaces, subcategories and shapes', () => {
  it('classifies blocks into top-level Hytale namespaces', () => {
    expect(namespaceOf(mk('Rock_Stone', { categories: ['Blocks.Rocks'] }))).toBe('blocks')
    expect(namespaceOf(mk('Furniture_Tavern_Door', { categories: ['Furniture.Doors'] }))).toBe(
      'furniture'
    )
    expect(namespaceOf(mk('Food_Bread', { categories: ['Items.Foods'] }))).toBe('items')
    expect(namespaceOf(mk('Editor_Marker', { categories: ['Tool.TechnicalBlocks'] }))).toBe('tools')
  })

  it('derives dynamic subcategories per namespace', () => {
    const blocks = [
      mk('Rock_Stone', { categories: ['Blocks.Rocks'] }),
      mk('Rock_Slate', { categories: ['Blocks.Rocks'] }),
      mk('Wood_Oak_Planks', { categories: ['Blocks.Wood'] }),
      mk('Furniture_Tavern_Door', { categories: ['Furniture.Doors'] }),
      mk('Furniture_Tavern_Lamp', { categories: ['Furniture.Lighting'] })
    ]
    expect(subcategoriesFor(blocks, 'blocks')).toEqual([
      { id: 'Blocks.Rocks', label: 'Rocks', count: 2 },
      { id: 'Blocks.Wood', label: 'Wood', count: 1 }
    ])
    expect(subcategoriesFor(blocks, 'furniture')).toEqual([
      { id: 'Furniture.Doors', label: 'Doors', count: 1 },
      { id: 'Furniture.Lighting', label: 'Lighting', count: 1 }
    ])
    expect(subcategoriesFor(blocks, 'recent')).toEqual([])
  })

  it('classifies Hytale architectural shapes accurately', () => {
    expect(shapeOf(mk('Rock_Stone', { drawType: 'Cube' }))).toBe('full')
    expect(shapeOf(mk('Wood_Oak_Stairs', { drawType: 'Model' }))).toBe('stairs')
    expect(shapeOf(mk('Wood_Oak_Roof_Steep', { drawType: 'Model' }))).toBe('roof')
    expect(shapeOf(mk('Wood_Oak_Half', { drawType: 'Model' }))).toBe('half')
    expect(shapeOf(mk('Rock_Stone_Wall', { drawType: 'Model' }))).toBe('wall')
    expect(shapeOf(mk('Wood_Oak_Fence', { drawType: 'Model' }))).toBe('fence')
    expect(shapeOf(mk('Wood_Oak_Beam', { drawType: 'Model' }))).toBe('beam')
    expect(
      shapeOf(mk('Furniture_Tavern_Door', { drawType: 'Model', categories: ['Furniture.Doors'] }))
    ).toBe('door')
    expect(
      shapeOf(
        mk('Furniture_Tavern_Chair', { drawType: 'Model', categories: ['Furniture.Furniture'] })
      )
    ).toBe('model')
  })
})

describe('Hytale block selection formatting', () => {
  const stairs = mk('Wood_Oak_Stairs', {
    drawType: 'Model',
    variantRotation: 'UpDownNESW',
    states: ['Corner_Left', 'Corner_Right']
  })

  it('formats and parses state, verified rotation and fluid overlay', () => {
    const encoded = formatHytaleSelection(stairs, {
      state: 'Corner_Left',
      rot: 2,
      fluid: { name: 'Water_Source', level: 1 }
    })
    expect(encoded).toBe('*Wood_Oak_Stairs_State_Definitions_Corner_Left@r=2,fl=Water_Source:1')
    expect(parseHytaleSelection(encoded)).toEqual({
      baseId: 'Wood_Oak_Stairs',
      state: 'Corner_Left',
      rot: 2,
      fluid: { name: 'Water_Source', level: 1 }
    })
  })

  it('clamps invalid rotation via VariantRotation.verify', () => {
    const cube = mk('Rock_Stone', { variantRotation: 'None' })
    expect(formatHytaleSelection(cube, { rot: 3 })).toBe('Rock_Stone')
  })
})

describe('filterBlocks', () => {
  const blocks = [
    mk('Rock_Stone', { categories: ['Blocks.Rocks'], set: 'Rock_Stone' }),
    mk('Wood_Oak_Stairs', { drawType: 'Model', categories: ['Blocks.Wood'], set: 'Wood_Oak' }),
    mk('Furniture_Tavern_Door', {
      drawType: 'Model',
      categories: ['Furniture.Doors'],
      set: 'Furniture_Tavern'
    }),
    mk('Furniture_Tavern_Lamp', {
      drawType: 'Model',
      categories: ['Furniture.Lighting'],
      set: 'Furniture_Tavern'
    })
  ]

  it('filters by namespace, subcategory and shape', () => {
    const ids = (q: Parameters<typeof filterBlocks>[1]): string[] =>
      filterBlocks(blocks, q).map((b) => b.id)

    expect(
      ids({ namespace: 'blocks', subcategory: 'all', shapes: [], search: '', recent: [] })
    ).toEqual(['Rock_Stone', 'Wood_Oak_Stairs'])
    expect(
      ids({
        namespace: 'blocks',
        subcategory: 'Blocks.Wood',
        shapes: ['stairs'],
        search: '',
        recent: []
      })
    ).toEqual(['Wood_Oak_Stairs'])
    expect(
      ids({
        namespace: 'furniture',
        subcategory: 'Furniture.Doors',
        shapes: [],
        search: '',
        recent: []
      })
    ).toEqual(['Furniture_Tavern_Door'])
  })

  it('searches across id, set, and categories regardless of namespace', () => {
    const ids = (search: string): string[] =>
      filterBlocks(blocks, { namespace: 'furniture', shapes: [], search, recent: [] }).map(
        (b) => b.id
      )
    expect(ids('oak stairs')).toEqual(['Wood_Oak_Stairs'])
    expect(ids('tavern')).toEqual(['Furniture_Tavern_Door', 'Furniture_Tavern_Lamp'])
    expect(ids('lighting')).toEqual(['Furniture_Tavern_Lamp'])
  })

  it('lists Recent with starred blocks first', () => {
    const recent = recentIds({
      recent: ['Furniture_Tavern_Lamp', 'Rock_Stone'],
      favourites: ['Rock_Stone']
    })
    expect(recent).toEqual(['Rock_Stone', 'Furniture_Tavern_Lamp'])
    expect(
      filterBlocks(blocks, { namespace: 'recent', shapes: [], search: '', recent }).map((b) => b.id)
    ).toEqual(['Rock_Stone', 'Furniture_Tavern_Lamp'])
  })
})
