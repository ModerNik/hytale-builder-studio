import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { compileBlockyModel, type BlockyModel } from './blockymodel'

const STRIDE = 11

function findLocalSlimPack(): string | null {
  // BS_CACHE is the app cache folder; slim packs live in its packs/ subfolder.
  const cache = process.env.BS_CACHE
  if (!cache) return null
  const dir = join(cache, 'packs')
  if (!existsSync(dir)) return null
  const hit = readdirSync(dir).find((f) => f.startsWith('vanilla-') && f.endsWith('.zip'))
  return hit ? join(dir, hit) : null
}

describe('compileBlockyModel', () => {
  it('compiles a 6-face unit box with outward normals matching front=+Z, right=+X, left=-X, top=+Y', () => {
    const model: BlockyModel = {
      nodes: [
        {
          position: { x: 0, y: 16, z: 0 },
          orientation: { x: 0, y: 0, z: 0, w: 1 },
          shape: {
            type: 'box',
            settings: { size: { x: 32, y: 32, z: 32 } },
            textureLayout: {
              front: { offset: { x: 0, y: 0 }, mirror: { x: false, y: false }, angle: 0 },
              back: { offset: { x: 0, y: 0 }, mirror: { x: false, y: false }, angle: 0 },
              right: { offset: { x: 0, y: 0 }, mirror: { x: false, y: false }, angle: 0 },
              left: { offset: { x: 0, y: 0 }, mirror: { x: false, y: false }, angle: 0 },
              top: { offset: { x: 0, y: 0 }, mirror: { x: false, y: false }, angle: 0 },
              bottom: { offset: { x: 0, y: 0 }, mirror: { x: false, y: false }, angle: 0 }
            }
          }
        }
      ]
    }
    const res = compileBlockyModel(model, { atlasUV: [0, 0, 1, 1], texWidth: 32, texHeight: 32 })
    expect(res.quadCount).toBe(6)

    const normals: [number, number, number][] = []
    for (let q = 0; q < res.quadCount; q++) {
      const i = q * 4 * STRIDE
      normals.push([res.vertices[i + 3], res.vertices[i + 4], res.vertices[i + 5]])
      // Every vertex lies in [0..1]^3
      for (let v = 0; v < 4; v++) {
        const vi = (q * 4 + v) * STRIDE
        expect(res.vertices[vi]).toBeGreaterThanOrEqual(-1e-5)
        expect(res.vertices[vi]).toBeLessThanOrEqual(1 + 1e-5)
        expect(res.vertices[vi + 1]).toBeGreaterThanOrEqual(-1e-5)
        expect(res.vertices[vi + 1]).toBeLessThanOrEqual(1 + 1e-5)
        expect(res.vertices[vi + 2]).toBeGreaterThanOrEqual(-1e-5)
        expect(res.vertices[vi + 2]).toBeLessThanOrEqual(1 + 1e-5)
      }
    }
    expect(normals).toEqual([
      [0, 0, 1], // front (+Z)
      [0, 0, -1], // back (-Z)
      [1, 0, 0], // right (+X)
      [-1, 0, 0], // left (-X)
      [0, 1, 0], // top (+Y)
      [0, -1, 0] // bottom (-Y)
    ])
  })

  it('propagates parent shape.offset to children without propagating parent shape.stretch', () => {
    const model: BlockyModel = {
      nodes: [
        {
          position: { x: 0, y: 0, z: 0 },
          shape: {
            type: 'none',
            offset: { x: 0, y: 16, z: 0 },
            stretch: { x: 0, y: 0, z: 0 } // must NOT collapse children!
          },
          children: [
            {
              position: { x: 0, y: 0, z: 0 },
              shape: {
                type: 'box',
                settings: { size: { x: 16, y: 16, z: 16 } },
                textureLayout: {
                  top: { offset: { x: 0, y: 0 }, mirror: { x: false, y: false }, angle: 0 }
                }
              }
            }
          ]
        }
      ]
    }
    const res = compileBlockyModel(model, { atlasUV: [0, 0, 1, 1], texWidth: 32, texHeight: 32 })
    expect(res.quadCount).toBe(1)
    // Center at y = 16, half-height = 8 -> top face sits at y = 24 / 32 = 0.75
    expect(res.vertices[1]).toBeCloseTo(0.75, 5)
  })

  it('flips winding and keeps outward normals for negative stretch shapes', () => {
    const model: BlockyModel = {
      nodes: [
        {
          position: { x: 0, y: 16, z: 0 },
          shape: {
            type: 'box',
            stretch: { x: -1, y: 1, z: 1 },
            settings: { size: { x: 32, y: 32, z: 32 } },
            textureLayout: {
              front: { offset: { x: 0, y: 0 }, mirror: { x: false, y: false }, angle: 0 },
              right: { offset: { x: 0, y: 0 }, mirror: { x: false, y: false }, angle: 0 }
            }
          }
        }
      ]
    }
    const res = compileBlockyModel(model, { atlasUV: [0, 0, 1, 1], texWidth: 32, texHeight: 32 })
    expect(res.quadCount).toBe(2)
    // front face stays at z=+16 -> outward normal is +Z
    expect([res.vertices[3], res.vertices[4], res.vertices[5]]).toEqual([0, 0, 1])
    // right face (x=+16) mirrored across X moves to x=-16 -> outward normal is -X
    const q1 = 4 * STRIDE
    expect([res.vertices[q1 + 3], res.vertices[q1 + 4], res.vertices[q1 + 5]]).toEqual([-1, 0, 0])
  })

  it('supports quad normals, doubleSided quads, flat shading, and customModelScale at bottom-center', () => {
    const model: BlockyModel = {
      nodes: [
        {
          position: { x: 0, y: 16, z: 0 },
          shape: {
            type: 'quad',
            doubleSided: true,
            shadingMode: 'flat',
            stretch: { x: 2, y: 1, z: 2 },
            settings: { size: { x: 16, y: 16 }, normal: '+Y' },
            textureLayout: {
              front: { offset: { x: 0, y: 0 }, mirror: { x: false, y: false }, angle: 0 }
            }
          }
        }
      ]
    }
    const res = compileBlockyModel(model, {
      atlasUV: [0, 0, 1, 1],
      texWidth: 32,
      texHeight: 32,
      scale: 0.5
    })
    expect(res.quadCount).toBe(2)
    // y=16 scaled by 0.5 around bottom-center (0.5, 0, 0.5) -> y = 16/32 * 0.5 = 0.25
    expect(res.vertices[1]).toBeCloseTo(0.25, 5)
    // stretch x=2, z=2 on 16x16 +Y quad -> width=32, scaled by 0.5 -> spans [0.25..0.75] in X and Z
    const xs = [0, 1, 2, 3].map((k) => res.vertices[k * STRIDE])
    expect(Math.min(...xs)).toBeCloseTo(0.25, 5)
    expect(Math.max(...xs)).toBeCloseTo(0.75, 5)
    // flat shading forces upward normal (0, 1, 0)
    expect([res.vertices[3], res.vertices[4], res.vertices[5]]).toEqual([0, 1, 0])
  })

  it('applies mirror before CW screen-space angle rotation for pixel UVs', () => {
    // Matches Stairs_Inverted_Corner_Left_SimpleUV: 32x32 face at offset (32, 0), angle 90 on 32x32 tex
    const model: BlockyModel = {
      nodes: [
        {
          position: { x: 0, y: 16, z: 0 },
          shape: {
            type: 'box',
            settings: { size: { x: 32, y: 32, z: 32 } },
            textureLayout: {
              top: { offset: { x: 32, y: 0 }, mirror: { x: false, y: false }, angle: 90 },
              bottom: { offset: { x: 32, y: 64 }, mirror: { x: false, y: true }, angle: 0 }
            }
          }
        }
      ]
    }
    const res = compileBlockyModel(model, {
      atlasUV: [0.25, 0.5, 0.75, 1.0],
      texWidth: 64,
      texHeight: 64
    })
    expect(res.quadCount).toBe(2)
    for (let v = 0; v < 8; v++) {
      const u = res.vertices[v * STRIDE + 6]
      const vv = res.vertices[v * STRIDE + 7]
      expect(u).toBeGreaterThanOrEqual(0.25 - 1e-6)
      expect(u).toBeLessThanOrEqual(0.75 + 1e-6)
      expect(vv).toBeGreaterThanOrEqual(0.5 - 1e-6)
      expect(vv).toBeLessThanOrEqual(1.0 + 1e-6)
    }
  })

  const slimPackPath = findLocalSlimPack()
  describe.skipIf(!slimPackPath)('vanilla 1,230+ .blockymodel corpus', () => {
    it('triangulates every vanilla .blockymodel with finite geometry, unit normals, and in-bounds UVs', () => {
      const files = unzipSync(new Uint8Array(readFileSync(slimPackPath!)), {
        filter: (f) => f.name.endsWith('.blockymodel')
      })
      const names = Object.keys(files)
      expect(names.length).toBeGreaterThanOrEqual(1230)

      const decoder = new TextDecoder()
      const atlasUV: [number, number, number, number] = [0.1, 0.2, 0.5, 0.8]
      let totalQuads = 0

      for (const name of names) {
        const model = JSON.parse(decoder.decode(files[name])) as BlockyModel
        const compiled = compileBlockyModel(model, {
          atlasUV,
          texWidth: 64,
          texHeight: 64
        })
        totalQuads += compiled.quadCount
        const v = compiled.vertices
        for (let i = 0; i < v.length; i += STRIDE) {
          if (!Number.isFinite(v[i]) || !Number.isFinite(v[i + 1]) || !Number.isFinite(v[i + 2])) {
            throw new Error(`Non-finite position in ${name}`)
          }
          const nlen = Math.hypot(v[i + 3], v[i + 4], v[i + 5])
          if (Math.abs(nlen - 1) > 1e-3) {
            throw new Error(`Non-unit normal (len=${nlen}) in ${name}`)
          }
          if (
            v[i + 6] < atlasUV[0] - 1e-6 ||
            v[i + 6] > atlasUV[2] + 1e-6 ||
            v[i + 7] < atlasUV[1] - 1e-6 ||
            v[i + 7] > atlasUV[3] + 1e-6
          ) {
            throw new Error(`UV out of atlas bounds in ${name}: (${v[i + 6]}, ${v[i + 7]})`)
          }
        }
      }
      expect(totalQuads).toBeGreaterThan(50_000)
    }, 30_000)
  })
})
