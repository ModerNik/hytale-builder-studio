// Block color loader and catalog-driven texture-atlas UV table builder for Web Worker chunk meshing.
import type {
  BlockyFaceUV,
  BlockyModel,
  BlockyNode
} from '@/entities/viewer/lib/render/blockymodel'
import {
  CUTOUT,
  LIQUID,
  OPAQUE,
  TRANSLUCENT,
  parseHexRgb,
  type AtlasSprite,
  type HytaleBlockDef,
  type HytaleResources,
  type UV
} from '@/entities/viewer/lib/render/resources'
import { DEFAULT_HYTALE_PATCHLINE, type HytalePatchline } from '@shared/hytale'
import { resourceUrl } from '@/shared/lib/urls'
import {
  FALLBACK_COLORS,
  type BlockAtlasMap,
  type Rgb,
  type WorldBlockShape
} from '../model/colors'

export {
  BIOME_TINTS,
  FALLBACK_COLORS,
  type BlockAtlasMap,
  type BlockUvEntry,
  type Rgb,
  type WorldBlockShape
} from '../model/colors'

// Temperate grass/foliage default matching tools/block_colors.py (#67b62d) and resources.ts
const DEFAULT_BIOME_TINT: readonly [number, number, number] = [0x67 / 255, 0xb6 / 255, 0x2d / 255]
// Neutral Hytale water tint for grayscale BlockTextures/Fluid_Water.png
const WATER_TINT: Rgb = [0.24, 0.5, 0.9]

const cachedColors = new Map<HytalePatchline, Promise<Record<string, Rgb>>>()

/** Clear cached color tables (used in tests). */
export function clearWorldColorsCache(): void {
  cachedColors.clear()
}

/** Load engine-measured top block colors for `patchline` (Hytale `info[id].top`, else mean `colors[id]`),
 * falling back to the default patchline, bundled resource colors, and built-in fallback RGBs. */
export function loadWorldColors(
  patchline: HytalePatchline = DEFAULT_HYTALE_PATCHLINE
): Promise<Record<string, Rgb>> {
  let pending = cachedColors.get(patchline)
  if (!pending) {
    const urls = [`hypack://colors/${patchline}.json`]
    if (patchline !== DEFAULT_HYTALE_PATCHLINE) {
      urls.push(`hypack://colors/${DEFAULT_HYTALE_PATCHLINE}.json`)
    }
    urls.push(resourceUrl('lib/hyb/data/block_colors.json'))
    pending = (async () => {
      const merged: Record<string, Rgb> = { ...FALLBACK_COLORS }
      for (const url of urls)
        try {
          const r = await fetch(url)
          if (r.ok) {
            const json = (await r.json()) as {
              colors?: Record<string, number[]>
              info?: Record<string, { top?: number[] }>
              blocks?: Record<string, { top?: number[] }>
            }
            for (const [k, v] of Object.entries(json.info ?? {})) {
              if (v?.top && v.top.length >= 3) merged[k] = [v.top[0], v.top[1], v.top[2]]
            }
            if (json.colors) {
              for (const [k, v] of Object.entries(json.colors)) {
                const short = k.split('[')[0]
                if (Array.isArray(v) && v.length >= 3 && !merged[short]) {
                  merged[short] = [v[0], v[1], v[2]]
                }
              }
            }
            if (json.blocks) {
              for (const [k, v] of Object.entries(json.blocks)) {
                const short = k.split('[')[0]
                if (v?.top && v.top.length >= 3 && !merged[short]) {
                  merged[short] = [v.top[0], v.top[1], v.top[2]]
                }
              }
            }
            break
          }
        } catch {
          // Offline / kit fallback
        }
      return merged
    })()
    cachedColors.set(patchline, pending)
  }
  return pending
}

/** Resolve multiplicative RGB tint for a block face, honouring per-face `tintFaces` / `biomeTintFaces`
 * so faces omitted from a per-face map (e.g. `Soil_Grass` bottom dirt) stay untinted. */
function resolveWorldFaceTint(def: HytaleBlockDef, face: 'up' | 'down' | 'side'): Rgb | undefined {
  let tintList: string[] | null | undefined
  if (def.tintFaces && Object.keys(def.tintFaces).length > 0) {
    tintList =
      face === 'side'
        ? (def.tintFaces.side ??
          def.tintFaces.north ??
          def.tintFaces.south ??
          def.tintFaces.east ??
          def.tintFaces.west)
        : def.tintFaces[face]
  } else if (face === 'up' && def.tintUp) {
    tintList = def.tintUp
  } else if (def.tint) {
    tintList = def.tint
  }
  const explicit = tintList?.length ? parseHexRgb(tintList[0]) : null

  let biomePct: number | null | undefined
  if (def.biomeTintFaces && Object.keys(def.biomeTintFaces).length > 0) {
    biomePct =
      face === 'side'
        ? (def.biomeTintFaces.side ??
          def.biomeTintFaces.north ??
          def.biomeTintFaces.south ??
          def.biomeTintFaces.east ??
          def.biomeTintFaces.west)
        : def.biomeTintFaces[face]
  } else {
    biomePct = def.biomeTint
  }

  if (explicit) {
    if (
      typeof biomePct === 'number' &&
      biomePct > 0 &&
      Math.max(...explicit) - Math.min(...explicit) < 0.03
    ) {
      const w = Math.max(0, Math.min(1, biomePct / 100))
      return [
        explicit[0] * (1 - w + w * DEFAULT_BIOME_TINT[0]),
        explicit[1] * (1 - w + w * DEFAULT_BIOME_TINT[1]),
        explicit[2] * (1 - w + w * DEFAULT_BIOME_TINT[2])
      ]
    }
    return explicit
  }

  if (typeof biomePct === 'number' && biomePct > 0) {
    const w = Math.max(0, Math.min(1, biomePct / 100))
    return [
      1 - w + w * DEFAULT_BIOME_TINT[0],
      1 - w + w * DEFAULT_BIOME_TINT[1],
      1 - w + w * DEFAULT_BIOME_TINT[2]
    ]
  }
  return undefined
}

function hitboxShape(
  hitboxes: Record<string, [number, number, number, number, number, number][]>,
  hitboxType: string
): WorldBlockShape {
  const boxes = hitboxes[hitboxType]
  if (!boxes || !boxes.length) return 'cube'
  let maxY = 0
  for (const b of boxes) {
    if (b[4] > maxY) maxY = b[4]
  }
  if (maxY > 0 && maxY <= 0.25) return 'thin'
  if (maxY > 0.25 && maxY <= 0.6) return 'slab'
  return 'cube'
}

interface PixelRect {
  x0: number
  y0: number
  x1: number
  y1: number
  area: number
}

function facePixelRect(face: BlockyFaceUV, fw: number, fh: number): PixelRect | null {
  if (fw <= 0 || fh <= 0) return null
  const ox = typeof face.offset?.x === 'number' ? face.offset.x : 0
  const oy = typeof face.offset?.y === 'number' ? face.offset.y : 0
  const sx = face.mirror?.x ? -1 : 1
  const sy = face.mirror?.y ? -1 : 1
  const angle = (((Math.round(typeof face.angle === 'number' ? face.angle : 0) % 360) + 360) %
    360) as number

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const corners: readonly [number, number][] = [
    [0, fh],
    [fw, fh],
    [fw, 0],
    [0, 0]
  ]
  for (const [cx, cy] of corners) {
    const dx = cx * sx
    const dy = cy * sy
    let rx: number
    let ry: number
    if (angle === 90) {
      rx = -dy
      ry = dx
    } else if (angle === 180) {
      rx = -dx
      ry = -dy
    } else if (angle === 270) {
      rx = dy
      ry = -dx
    } else {
      rx = dx
      ry = dy
    }
    const px = ox + rx
    const py = oy + ry
    if (px < minX) minX = px
    if (px > maxX) maxX = px
    if (py < minY) minY = py
    if (py > maxY) maxY = py
  }
  const area = (maxX - minX) * (maxY - minY)
  if (!(area > 0)) return null
  return { x0: minX, y0: minY, x1: maxX, y1: maxY, area }
}

/** Find the largest textured face pixel rect inside a `.blockymodel` (cached per model path). */
function extractModelPrimaryRect(model: BlockyModel | null): PixelRect | null {
  if (!model?.nodes?.length) return null
  let best: PixelRect | null = null

  const consider = (rect: PixelRect | null): void => {
    if (rect && (!best || rect.area > best.area)) best = rect
  }

  const walk = (nodes: BlockyNode[]): void => {
    for (const node of nodes) {
      const sh = node.shape
      if (sh && sh.visible !== false && sh.textureLayout) {
        const sz = sh.settings?.size
        const sx = typeof sz?.x === 'number' ? Math.abs(sz.x) : 0
        const sy = typeof sz?.y === 'number' ? Math.abs(sz.y) : 0
        const szz = typeof sz?.z === 'number' ? Math.abs(sz.z) : 0
        if (sh.type === 'quad' && sh.textureLayout.front) {
          consider(facePixelRect(sh.textureLayout.front, sx, sy))
        } else if (sh.type === 'box') {
          if (sh.textureLayout.top) consider(facePixelRect(sh.textureLayout.top, sx, szz))
          if (sh.textureLayout.bottom) consider(facePixelRect(sh.textureLayout.bottom, sx, szz))
          if (sh.textureLayout.front) consider(facePixelRect(sh.textureLayout.front, sx, sy))
          if (sh.textureLayout.back) consider(facePixelRect(sh.textureLayout.back, sx, sy))
          if (sh.textureLayout.left) consider(facePixelRect(sh.textureLayout.left, szz, sy))
          if (sh.textureLayout.right) consider(facePixelRect(sh.textureLayout.right, szz, sy))
        }
      }
      if (node.children?.length) walk(node.children)
    }
  }
  walk(model.nodes)
  return best
}

function subUvFromRect(sprite: AtlasSprite, rect: PixelRect | null): UV {
  if (!rect || sprite.width <= 0 || sprite.height <= 0) return sprite.uv
  const x0 = Math.max(0, Math.min(sprite.width, rect.x0))
  const y0 = Math.max(0, Math.min(sprite.height, rect.y0))
  const x1 = Math.max(0, Math.min(sprite.width, rect.x1))
  const y1 = Math.max(0, Math.min(sprite.height, rect.y1))
  const w = x1 - x0
  const h = y1 - y0
  if (w < 4 || h < 4) return sprite.uv
  // Preserve natural short-plant padding inside 32x32 textures (e.g. 32x10 grass tufts sitting at y=22..32)
  if (
    sprite.width <= 32 &&
    sprite.height <= 32 &&
    w >= sprite.width - 2 &&
    y1 >= sprite.height - 2
  ) {
    return sprite.uv
  }
  const [u0, v0, u1, v1] = sprite.uv
  const du = u1 - u0
  const dv = v1 - v0
  return [
    u0 + (x0 / sprite.width) * du,
    v0 + (y0 / sprite.height) * dv,
    u0 + (x1 / sprite.width) * du,
    v0 + (y1 / sprite.height) * dv
  ]
}

/** Extract a serializable block->UV and catalog-metadata lookup table from Hytale's loaded render pack. */
export function buildBlockAtlasMap(res: HytaleResources | null): BlockAtlasMap | null {
  if (!res) return null
  const { blocks, fluids, hitboxes } = res.catalog
  const out: BlockAtlasMap = {}
  const modelRectCache = new Map<string, PixelRect | null>()

  const getModelRect = (modelPath: string | null): PixelRect | null => {
    if (!modelPath) return null
    let rect = modelRectCache.get(modelPath)
    if (rect === undefined) {
      rect = extractModelPrimaryRect(res.getBlockyModel(modelPath))
      modelRectCache.set(modelPath, rect)
    }
    return rect
  }

  // 1. Fluids from catalog.fluids (Water, Lava, Poison, Slime, Tar...)
  for (const [id, fl] of Object.entries(fluids)) {
    if (fl.drawType === 'None') continue
    const tex = fl.textures?.[0]
    const texPath = tex ? (tex.up ?? tex.all ?? tex.sides ?? tex.down) : undefined
    const sp = texPath ? res.getSprite(texPath) : null
    if (!sp) continue

    const isWater = id === 'Water' || id.startsWith('Water_')
    const isOpaqueLiquid = id.startsWith('Lava') || id.startsWith('Tar')
    const bucket = fl.requiresAlphaBlending && !isOpaqueLiquid ? LIQUID : OPAQUE
    const tint = isWater ? WATER_TINT : undefined

    out[id] = {
      top: sp.uv,
      side: sp.uv,
      bottom: sp.uv,
      bucket,
      tintTop: tint,
      tintSide: tint,
      tintBottom: tint,
      shape: 'cube',
      liquid: true,
      leaves: false,
      opaque: false,
      selfCull: true
    }
  }

  // 2. Blocks from catalog.blocks
  for (const [id, def] of Object.entries(blocks)) {
    if (def.drawType === 'Empty') continue

    // Cube / CubeWithModel blocks with direct face textures
    if ((def.drawType === 'Cube' || def.drawType === 'CubeWithModel') && def.textures?.length) {
      const tex = def.textures[0]
      const sideMaskKey = res.getSideMaskSpriteKey(id, 0)
      const topPath = tex.up ?? tex.all ?? tex.down
      const botPath = tex.down ?? tex.all ?? tex.up
      const sidePath =
        sideMaskKey ??
        tex.sides ??
        tex.north ??
        tex.south ??
        tex.east ??
        tex.west ??
        tex.all ??
        topPath

      const topSp = topPath ? res.getSprite(topPath) : null
      const sideSp = sidePath ? res.getSprite(sidePath) : topSp
      const botSp = botPath ? res.getSprite(botPath) : sideSp
      if (topSp && sideSp && botSp) {
        const isTranslucent =
          def.requiresAlphaBlending || topSp.kind === TRANSLUCENT || sideSp.kind === TRANSLUCENT
        const isCutout =
          topSp.kind === CUTOUT ||
          sideSp.kind === CUTOUT ||
          (def.opacity === 'Cutout' && def.material !== 'Solid')
        const bucket = isTranslucent ? TRANSLUCENT : isCutout ? CUTOUT : OPAQUE
        const shape = hitboxShape(hitboxes, def.hitboxType)
        const opaque =
          bucket === OPAQUE &&
          shape === 'cube' &&
          def.opacity === 'Solid' &&
          !def.requiresAlphaBlending
        const selfCull = bucket === TRANSLUCENT || (bucket === CUTOUT && def.material === 'Solid')

        const tintTop = resolveWorldFaceTint(def, 'up')
        // Pre-composited TextureSideMask sprites already bake the top grass/foliage tint
        const tintSide = sideMaskKey ? undefined : resolveWorldFaceTint(def, 'side')
        const tintBottom = resolveWorldFaceTint(def, 'down')

        out[id] = {
          top: topSp.uv,
          side: sideSp.uv,
          bottom: botSp.uv,
          bucket,
          tintTop,
          tintSide,
          tintBottom,
          shape,
          liquid: false,
          leaves: false,
          opaque,
          selfCull
        }
        continue
      }
    }

    // Model blocks (leaves, plants, grass, flowers, rubble, slabs, branches, furniture...)
    const modelTexPath =
      def.customModelTexture?.[0]?.texture ??
      def.textures?.[0]?.all ??
      def.textures?.[0]?.up ??
      def.textures?.[0]?.sides
    const sp = modelTexPath ? res.getSprite(modelTexPath) : null
    if (!sp) continue

    const isEmptyMat = def.material === 'Empty'
    const isCutoutLeaf = isEmptyMat && def.opacity === 'Cutout'
    const isCrossPlant = isEmptyMat && def.opacity !== 'Cutout'
    const hbShape = hitboxShape(hitboxes, def.hitboxType)

    // Extract primary face UV for foliage/plants or non-square/cutout model sheets
    const needsSubUv = isEmptyMat || sp.width !== sp.height || sp.kind === CUTOUT
    const uv = needsSubUv ? subUvFromRect(sp, getModelRect(def.customModel)) : sp.uv

    const tint = resolveWorldFaceTint(def, 'up') ?? resolveWorldFaceTint(def, 'side')

    if (isCutoutLeaf) {
      const shape: WorldBlockShape = hbShape === 'thin' ? 'thin' : 'cube'
      out[id] = {
        top: uv,
        side: uv,
        bottom: uv,
        bucket: CUTOUT,
        tintTop: tint,
        tintSide: tint,
        tintBottom: tint,
        shape,
        liquid: false,
        leaves: shape === 'cube',
        opaque: false,
        selfCull: false
      }
    } else if (isCrossPlant) {
      const bucket = def.requiresAlphaBlending || sp.kind === TRANSLUCENT ? TRANSLUCENT : CUTOUT
      out[id] = {
        top: uv,
        side: uv,
        bottom: uv,
        bucket,
        tintTop: tint,
        tintSide: tint,
        tintBottom: tint,
        shape: 'cross',
        liquid: false,
        leaves: false,
        opaque: false,
        selfCull: false
      }
    } else {
      const bucket =
        def.requiresAlphaBlending || sp.kind === TRANSLUCENT
          ? TRANSLUCENT
          : sp.kind === CUTOUT
            ? CUTOUT
            : OPAQUE
      out[id] = {
        top: uv,
        side: uv,
        bottom: uv,
        bucket,
        tintTop: tint,
        tintSide: tint,
        tintBottom: tint,
        shape: hbShape,
        liquid: false,
        leaves: false,
        opaque: false,
        selfCull: bucket === TRANSLUCENT
      }
    }
  }

  return out
}
