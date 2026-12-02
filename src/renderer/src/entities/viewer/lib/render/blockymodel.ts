// Pure TypeScript Hytale `.blockymodel` 3D geometry compiler.
// Verified against all 1,230 vanilla Common/Blocks/**/*.blockymodel files in Hytale 0.7.7:
// - 1 block = 32 model units; model space [-16..16] x [0..32] x [-16..16] -> unit cell [0..1]^3
// - Children inherit parent position, orientation, AND shape.offset (never shape.stretch)
// - Box faces: front=+Z, back=-Z, right=+X, left=-X, top=+Y, bottom=-Y
// - Pixel-space UV layout applies mirror before CW screen-space angle rotation, then adds offset
// - Negative stretch determinants invert quad winding so back-face culling stays outward-facing
import * as THREE from 'three'
import type { UV } from './resources'

export interface Vec3Obj {
  x?: number
  y?: number
  z?: number
}

export interface QuatObj {
  x?: number
  y?: number
  z?: number
  w?: number
}

export interface BlockyFaceUV {
  offset?: { x?: number; y?: number }
  mirror?: { x?: boolean; y?: boolean }
  angle?: number
}

export interface BlockyShapeSettings {
  size?: Vec3Obj
  normal?: '+X' | '-X' | '+Y' | '-Y' | '+Z' | '-Z' | string
  isPiece?: boolean
  isStaticBox?: boolean
}

export type BlockyShadingMode = 'standard' | 'flat' | 'fullbright' | 'reflective' | string

export interface BlockyShape {
  type?: 'box' | 'quad' | 'none' | string
  offset?: Vec3Obj
  stretch?: Vec3Obj
  settings?: BlockyShapeSettings
  textureLayout?: Record<string, BlockyFaceUV>
  visible?: boolean
  doubleSided?: boolean
  shadingMode?: BlockyShadingMode
}

export interface BlockyNode {
  id?: string
  name?: string
  position?: Vec3Obj
  orientation?: QuatObj
  shape?: BlockyShape
  children?: BlockyNode[]
}

export interface BlockyModel {
  lod?: string
  format?: string
  nodes?: BlockyNode[]
}

export interface CompiledBlockyModel {
  /** Interleaved vertex buffer (4 vertices per quad, stride 11: x,y,z, nx,ny,nz, u,v, r,g,b). */
  vertices: Float32Array
  quadCount: number
}

export interface CompileBlockyModelOptions {
  /** Atlas UV rect [u0, v0, u1, v1] of the texture PNG. */
  atlasUV: UV
  /** Pixel dimensions of the source texture PNG (used to map pixel-space textureLayout). */
  texWidth: number
  texHeight: number
  /** BlockType.customModelScale (defaults to 1.0, scaled around block bottom-center (0.5, 0, 0.5)). */
  scale?: number
}

const STRIDE = 11 // x y z, nx ny nz, u v, r g b
const UNITS_PER_BLOCK = 32

type BoxFaceName = 'front' | 'back' | 'right' | 'left' | 'top' | 'bottom'
const BOX_FACES: readonly BoxFaceName[] = ['front', 'back', 'right', 'left', 'top', 'bottom']

const _pos = new THREE.Vector3()
const _quat = new THREE.Quaternion()
const _off = new THREE.Vector3()
const _one = new THREE.Vector3(1, 1, 1)
const _local = new THREE.Matrix4()
const _offMat = new THREE.Matrix4()
const _v0 = new THREE.Vector3()
const _v1 = new THREE.Vector3()
const _v2 = new THREE.Vector3()
const _v3 = new THREE.Vector3()
const _e1 = new THREE.Vector3()
const _e2 = new THREE.Vector3()
const _norm = new THREE.Vector3()

function num(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

/**
 * Compute 4 atlas UV pairs [BL, BR, TR, TL] for a face of pixel size (fw, fh).
 * Applies mirror signs before CW rotation in screen coordinates (x right, y down),
 * then translates by offset and clamps to texture bounds before mapping into atlasUV.
 */
function computeFaceUVs(
  face: BlockyFaceUV,
  fw: number,
  fh: number,
  texW: number,
  texH: number,
  atlasUV: UV
): [number, number, number, number, number, number, number, number] {
  const ox = num(face.offset?.x, 0)
  const oy = num(face.offset?.y, 0)
  const sx = face.mirror?.x ? -1 : 1
  const sy = face.mirror?.y ? -1 : 1
  const angle = (((Math.round(num(face.angle, 0)) % 360) + 360) % 360) as number

  const [u0, v0, u1, v1] = atlasUV
  const du = u1 - u0
  const dv = v1 - v0
  const invW = texW > 0 ? 1 / texW : 0
  const invH = texH > 0 ? 1 / texH : 0

  // Pixel corners in quad vertex order: BL=(0, fh), BR=(fw, fh), TR=(fw, 0), TL=(0, 0)
  const corners: readonly [number, number][] = [
    [0, fh],
    [fw, fh],
    [fw, 0],
    [0, 0]
  ]
  const out: [number, number, number, number, number, number, number, number] = [
    0, 0, 0, 0, 0, 0, 0, 0
  ]
  for (let i = 0; i < 4; i++) {
    const dx = corners[i][0] * sx
    const dy = corners[i][1] * sy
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
    const px = clamp(ox + rx, 0, texW)
    const py = clamp(oy + ry, 0, texH)
    out[i * 2] = u0 + px * invW * du
    out[i * 2 + 1] = v0 + py * invH * dv
  }
  return out
}

function pushQuad(
  out: number[],
  p0: THREE.Vector3,
  p1: THREE.Vector3,
  p2: THREE.Vector3,
  p3: THREE.Vector3,
  uvs: readonly [number, number, number, number, number, number, number, number],
  flipWinding: boolean,
  scale: number,
  shadingMode: BlockyShadingMode | undefined
): void {
  const a = p0
  const b = flipWinding ? p3 : p1
  const c = p2
  const d = flipWinding ? p1 : p3

  _e1.subVectors(b, a)
  _e2.subVectors(c, a)
  _norm.crossVectors(_e1, _e2)
  const lenSq = _norm.lengthSq()
  if (lenSq < 1e-12) return
  _norm.multiplyScalar(1 / Math.sqrt(lenSq))

  // Flat / fullbright shapes (grass plants, glowing strips) use an upward-biased normal
  // so directional lighting doesn't harshly darken thin crossed foliage cards.
  let nx = _norm.x + 0
  let ny = _norm.y + 0
  let nz = _norm.z + 0
  if (shadingMode === 'flat' || shadingMode === 'fullbright') {
    nx = 0
    ny = 1
    nz = 0
  }

  const ua = uvs[0]
  const va = uvs[1]
  const ub = flipWinding ? uvs[6] : uvs[2]
  const vb = flipWinding ? uvs[7] : uvs[3]
  const uc = uvs[4]
  const vc = uvs[5]
  const ud = flipWinding ? uvs[2] : uvs[6]
  const vd = flipWinding ? uvs[3] : uvs[7]

  const s = scale / UNITS_PER_BLOCK
  const emit = (p: THREE.Vector3, u: number, v: number): void => {
    out.push(p.x * s + 0.5, p.y * s, p.z * s + 0.5, nx, ny, nz, u, v, 1, 1, 1)
  }
  emit(a, ua, va)
  emit(b, ub, vb)
  emit(c, uc, vc)
  emit(d, ud, vd)
}

function setBoxFaceCorners(
  face: BoxFaceName,
  hx: number,
  hy: number,
  hz: number,
  sx: number,
  sy: number,
  sz: number
): void {
  const x0 = -hx * sx
  const x1 = hx * sx
  const y0 = -hy * sy
  const y1 = hy * sy
  const z0 = -hz * sz
  const z1 = hz * sz
  // BL, BR, TR, TL (CCW from outside when sx*sy*sz > 0)
  switch (face) {
    case 'front':
      _v0.set(x0, y0, z1)
      _v1.set(x1, y0, z1)
      _v2.set(x1, y1, z1)
      _v3.set(x0, y1, z1)
      break
    case 'back':
      _v0.set(x1, y0, z0)
      _v1.set(x0, y0, z0)
      _v2.set(x0, y1, z0)
      _v3.set(x1, y1, z0)
      break
    case 'right':
      _v0.set(x1, y0, z1)
      _v1.set(x1, y0, z0)
      _v2.set(x1, y1, z0)
      _v3.set(x1, y1, z1)
      break
    case 'left':
      _v0.set(x0, y0, z0)
      _v1.set(x0, y0, z1)
      _v2.set(x0, y1, z1)
      _v3.set(x0, y1, z0)
      break
    case 'top':
      _v0.set(x0, y1, z1)
      _v1.set(x1, y1, z1)
      _v2.set(x1, y1, z0)
      _v3.set(x0, y1, z0)
      break
    case 'bottom':
      _v0.set(x0, y0, z0)
      _v1.set(x1, y0, z0)
      _v2.set(x1, y0, z1)
      _v3.set(x0, y0, z1)
      break
  }
}

function setQuadCorners(
  normal: string,
  qw: number,
  qh: number,
  sx: number,
  sy: number,
  sz: number
): number {
  const hw = qw / 2
  const hh = qh / 2
  switch (normal) {
    case '-Z':
      _v0.set(hw * sx, -hh * sy, 0)
      _v1.set(-hw * sx, -hh * sy, 0)
      _v2.set(-hw * sx, hh * sy, 0)
      _v3.set(hw * sx, hh * sy, 0)
      return sx * sy
    case '+X':
      _v0.set(0, -hh * sy, hw * sz)
      _v1.set(0, -hh * sy, -hw * sz)
      _v2.set(0, hh * sy, -hw * sz)
      _v3.set(0, hh * sy, hw * sz)
      return sz * sy
    case '-X':
      _v0.set(0, -hh * sy, -hw * sz)
      _v1.set(0, -hh * sy, hw * sz)
      _v2.set(0, hh * sy, hw * sz)
      _v3.set(0, hh * sy, -hw * sz)
      return sz * sy
    case '+Y':
      _v0.set(-hw * sx, 0, hh * sz)
      _v1.set(hw * sx, 0, hh * sz)
      _v2.set(hw * sx, 0, -hh * sz)
      _v3.set(-hw * sx, 0, -hh * sz)
      return sx * sz
    case '-Y':
      _v0.set(-hw * sx, 0, -hh * sz)
      _v1.set(hw * sx, 0, -hh * sz)
      _v2.set(hw * sx, 0, hh * sz)
      _v3.set(-hw * sx, 0, hh * sz)
      return sx * sz
    case '+Z':
    default:
      _v0.set(-hw * sx, -hh * sy, 0)
      _v1.set(hw * sx, -hh * sy, 0)
      _v2.set(hw * sx, hh * sy, 0)
      _v3.set(-hw * sx, hh * sy, 0)
      return sx * sy
  }
}

/** Compile a parsed `.blockymodel` JSON tree into unit-cell [0..1]^3 interleaved quads. */
export function compileBlockyModel(
  model: BlockyModel,
  opts: CompileBlockyModelOptions
): CompiledBlockyModel {
  const { atlasUV, texWidth, texHeight } = opts
  const scale = num(opts.scale, 1)
  const out: number[] = []

  const walk = (nodes: BlockyNode[] | undefined, parentFrame: THREE.Matrix4): void => {
    if (!nodes?.length) return
    for (const node of nodes) {
      _pos.set(num(node.position?.x, 0), num(node.position?.y, 0), num(node.position?.z, 0))
      _quat.set(
        num(node.orientation?.x, 0),
        num(node.orientation?.y, 0),
        num(node.orientation?.z, 0),
        num(node.orientation?.w, 1)
      )
      if (_quat.lengthSq() < 1e-12) _quat.identity()
      else _quat.normalize()

      _local.compose(_pos, _quat, _one)
      const nodeFrame = new THREE.Matrix4().multiplyMatrices(parentFrame, _local)

      const shape = node.shape
      if (shape?.offset) {
        _off.set(num(shape.offset.x, 0), num(shape.offset.y, 0), num(shape.offset.z, 0))
        if (_off.x !== 0 || _off.y !== 0 || _off.z !== 0) {
          _offMat.makeTranslation(_off.x, _off.y, _off.z)
          nodeFrame.multiply(_offMat)
        }
      }

      if (shape && shape.visible !== false && shape.type && shape.type !== 'none') {
        const sx = num(shape.stretch?.x, 1)
        const sy = num(shape.stretch?.y, 1)
        const sz = num(shape.stretch?.z, 1)
        const layout = shape.textureLayout
        const size = shape.settings?.size
        const doubleSided = Boolean(shape.doubleSided)

        if (shape.type === 'box' && layout && size) {
          const bx = Math.abs(num(size.x, 0))
          const by = Math.abs(num(size.y, 0))
          const bz = Math.abs(num(size.z, 0))
          const det = sx * sy * sz
          if (det !== 0) {
            const flip = det < 0
            const hx = bx / 2
            const hy = by / 2
            const hz = bz / 2
            for (const face of BOX_FACES) {
              const fuv = layout[face]
              if (!fuv) continue
              const fw = face === 'left' || face === 'right' ? bz : bx
              const fh = face === 'top' || face === 'bottom' ? bz : by
              if (fw <= 0 || fh <= 0) continue
              setBoxFaceCorners(face, hx, hy, hz, sx, sy, sz)
              _v0.applyMatrix4(nodeFrame)
              _v1.applyMatrix4(nodeFrame)
              _v2.applyMatrix4(nodeFrame)
              _v3.applyMatrix4(nodeFrame)
              const uvs = computeFaceUVs(fuv, fw, fh, texWidth, texHeight, atlasUV)
              pushQuad(out, _v0, _v1, _v2, _v3, uvs, flip, scale, shape.shadingMode)
              if (doubleSided) {
                pushQuad(out, _v0, _v1, _v2, _v3, uvs, !flip, scale, shape.shadingMode)
              }
            }
          }
        } else if (shape.type === 'quad' && layout && size) {
          const qw = Math.abs(num(size.x, 0))
          const qh = Math.abs(num(size.y, 0))
          const fuv = layout.front ?? Object.values(layout)[0]
          if (qw > 0 && qh > 0 && fuv) {
            const normal = shape.settings?.normal ?? '+Z'
            const tangentDet = setQuadCorners(normal, qw, qh, sx, sy, sz)
            if (tangentDet !== 0) {
              const det = sx * sy * sz
              const flip = det !== 0 ? det < 0 : tangentDet < 0
              _v0.applyMatrix4(nodeFrame)
              _v1.applyMatrix4(nodeFrame)
              _v2.applyMatrix4(nodeFrame)
              _v3.applyMatrix4(nodeFrame)
              const uvs = computeFaceUVs(fuv, qw, qh, texWidth, texHeight, atlasUV)
              pushQuad(out, _v0, _v1, _v2, _v3, uvs, flip, scale, shape.shadingMode)
              if (doubleSided) {
                pushQuad(out, _v0, _v1, _v2, _v3, uvs, !flip, scale, shape.shadingMode)
              }
            }
          }
        }
      }

      if (node.children?.length) walk(node.children, nodeFrame)
    }
  }

  walk(model.nodes, new THREE.Matrix4())
  const vertices = new Float32Array(out)
  return { vertices, quadCount: vertices.length / STRIDE / 4 }
}
