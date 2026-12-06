// Zero-dependency Hytale block color defaults, biome tints, and atlas UV types shared by main thread and Web Worker.
import {
  BIOME_BADLANDS,
  BIOME_CHERRY,
  BIOME_DARK_FOREST,
  BIOME_DESERT,
  BIOME_FOREST,
  BIOME_JUNGLE,
  BIOME_PLAINS,
  BIOME_SNOW,
  BIOME_SWAMP,
  BIOME_TAIGA
} from '@shared/world-tiles'

export type Rgb = [number, number, number]

export interface BiomeTint {
  grass: Rgb
  foliage: Rgb
  water: Rgb
}

export type WorldBlockShape = 'cube' | 'cross' | 'slab' | 'thin'

export interface BlockUvEntry {
  top: [number, number, number, number]
  side: [number, number, number, number]
  bottom: [number, number, number, number]
  bucket: number
  tintTop?: Rgb
  tintSide?: Rgb
  tintBottom?: Rgb
  /** Catalog-driven voxel shape: full cube, crossed plant quads, half slab, or thin ground layer. */
  shape?: WorldBlockShape
  /** True for catalog liquids (0.875 surface height, fluid neighbor culling, no chunk-border walls). */
  liquid?: boolean
  /** True for cutout canopy leaf blocks (fast-leaf neighbor culling). */
  leaves?: boolean
  /** True for solid full-cube occluders (neighbor face culling + AO). */
  opaque?: boolean
  /** True for translucent or cutout solid blocks that self-cull against matching neighbors. */
  selfCull?: boolean
}

export type BlockAtlasMap = Record<string, BlockUvEntry>

export const BIOME_TINTS: Record<number, BiomeTint> = {
  [BIOME_PLAINS]: {
    grass: [0.4, 0.71, 0.18],
    foliage: [0.18, 0.4, 0.09],
    water: [0.22, 0.48, 0.85]
  },
  [BIOME_FOREST]: {
    grass: [0.38, 0.67, 0.17],
    foliage: [0.18, 0.4, 0.09],
    water: [0.21, 0.47, 0.84]
  },
  [BIOME_TAIGA]: {
    grass: [0.16, 0.67, 0.39],
    foliage: [0.14, 0.34, 0.31],
    water: [0.18, 0.42, 0.74]
  },
  [BIOME_SWAMP]: {
    grass: [0.27, 0.58, 0.44],
    foliage: [0.23, 0.42, 0.19],
    water: [0.35, 0.48, 0.41]
  },
  [BIOME_DESERT]: {
    grass: [0.92, 0.77, 0.42],
    foliage: [0.68, 0.65, 0.22],
    water: [0.25, 0.56, 0.84]
  },
  [BIOME_JUNGLE]: {
    grass: [0.17, 0.49, 0.1],
    foliage: [0.17, 0.43, 0.14],
    water: [0.18, 0.55, 0.86]
  },
  [BIOME_SNOW]: {
    grass: [0.5, 0.71, 0.59],
    foliage: [0.77, 0.82, 0.83],
    water: [0.22, 0.38, 0.72]
  },
  [BIOME_BADLANDS]: {
    grass: [0.7, 0.52, 0.25],
    foliage: [0.62, 0.5, 0.18],
    water: [0.26, 0.52, 0.8]
  },
  [BIOME_DARK_FOREST]: {
    grass: [0.17, 0.49, 0.1],
    foliage: [0.18, 0.27, 0.16],
    water: [0.2, 0.43, 0.78]
  },
  [BIOME_CHERRY]: {
    grass: [0.66, 0.85, 0.48],
    foliage: [0.82, 0.53, 0.08],
    water: [0.28, 0.56, 0.88]
  }
}

/** Fallback colours for common Hytale terrain blocks (used offline / in /kit or before block_colors.json loads). */
export const FALLBACK_COLORS: Record<string, Rgb> = {
  // Soils & grass
  Soil_Grass: [0.38, 0.67, 0.17],
  Soil_Grass_Cold: [0.16, 0.67, 0.39],
  Soil_Grass_Dry: [0.92, 0.77, 0.42],
  Soil_Grass_Deep: [0.17, 0.49, 0.1],
  Soil_Grass_Wet: [0.27, 0.58, 0.44],
  Soil_Grass_Burnt: [0.38, 0.67, 0.17],
  Soil_Dirt: [0.54, 0.4, 0.17],
  Soil_Dirt_Cold: [0.3, 0.27, 0.23],
  Soil_Dirt_Dry: [0.63, 0.47, 0.25],
  Soil_Dirt_Burnt: [0.32, 0.23, 0.16],
  Soil_Pathway: [0.52, 0.38, 0.18],
  Soil_Mud: [0.3, 0.19, 0.13],
  Soil_Mud_Dry: [0.42, 0.26, 0.16],
  Soil_Sand: [0.81, 0.65, 0.27],
  Soil_Sand_Red: [0.7, 0.46, 0.23],
  Soil_Sand_White: [0.88, 0.77, 0.41],
  Soil_Gravel: [0.45, 0.44, 0.3],
  Soil_Gravel_Sand: [0.77, 0.61, 0.28],
  Soil_Clay: [0.59, 0.38, 0.22],
  Soil_Clay_Grey: [0.37, 0.36, 0.26],
  Soil_Snow: [0.86, 0.94, 0.96],
  Soil_Leaves: [0.61, 0.64, 0.19],
  Soil_Leaves_Full: [0.61, 0.64, 0.19],

  // Rocks & ice
  Rock_Stone: [0.47, 0.47, 0.35],
  Rock_Stone_Cobble: [0.42, 0.4, 0.28],
  Rock_Stone_Mossy: [0.41, 0.46, 0.25],
  Rock_Quartzite: [0.57, 0.51, 0.31],
  Rock_Sandstone: [0.72, 0.53, 0.28],
  Rock_Sandstone_Red: [0.52, 0.32, 0.19],
  Rock_Basalt: [0.28, 0.27, 0.2],
  Rock_Shale: [0.24, 0.28, 0.28],
  Rock_Slate: [0.16, 0.16, 0.16],
  Rock_Chalk: [0.84, 0.82, 0.79],
  Rock_Marble: [0.73, 0.72, 0.68],
  Rock_Volcanic: [0.2, 0.16, 0.16],
  Rock_Ice: [0.81, 0.92, 0.98],
  Rock_Ice_Permafrost: [0.54, 0.79, 0.9],
  Rock_Bedrock: [0.12, 0.08, 0.16],

  // Fluids
  Water: [0.22, 0.48, 0.85],
  Water_Source: [0.22, 0.48, 0.85],
  Water_Finite: [0.22, 0.48, 0.85],
  Lava: [0.95, 0.42, 0.12],
  Lava_Source: [0.95, 0.42, 0.12],
  Poison: [0.54, 0.73, 0.17],
  Poison_Source: [0.54, 0.73, 0.17],
  Slime: [0.23, 0.68, 0.3],
  Slime_Source: [0.23, 0.68, 0.3],
  Tar: [0.22, 0.16, 0.13],
  Tar_Source: [0.22, 0.16, 0.13],

  // Wood trunks & planks
  Wood_Oak_Trunk: [0.53, 0.34, 0.22],
  Wood_Fir_Trunk: [0.47, 0.34, 0.23],
  Wood_Cedar_Trunk: [0.47, 0.29, 0.18],
  Wood_Redwood_Trunk: [0.43, 0.24, 0.15],
  Wood_Birch_Trunk: [0.79, 0.7, 0.55],
  Wood_Aspen_Trunk: [0.68, 0.61, 0.48],
  Wood_Softwood_Planks: [0.44, 0.29, 0.17],

  // Leaves & foliage
  Plant_Leaves_Oak: [0.18, 0.4, 0.09],
  Plant_Leaves_Fir: [0.12, 0.31, 0.19],
  Plant_Leaves_Fir_Tip: [0.12, 0.31, 0.19],
  Plant_Leaves_Cedar: [0.14, 0.34, 0.31],
  Plant_Leaves_Redwood: [0.18, 0.27, 0.16],
  Plant_Leaves_Birch: [0.59, 0.68, 0.11],
  Plant_Leaves_Aspen: [0.82, 0.53, 0.08],
  Plant_Leaves_Autumn: [0.79, 0.36, 0.12],
  Plant_Leaves_Jungle: [0.17, 0.43, 0.14],
  Plant_Leaves_Snow: [0.77, 0.82, 0.83],
  Plant_Leaves_Palm: [0.47, 0.46, 0.09],
  Plant_Grass_Sharp: [0.35, 0.61, 0.15],
  Plant_Grass_Lush_Short: [0.14, 0.41, 0.17],
  Plant_Grass_Sharp_Tall: [0.32, 0.56, 0.14],
  Plant_Fern: [0.18, 0.43, 0.1],
  Plant_Bush_Lush: [0.12, 0.27, 0.13]
}
