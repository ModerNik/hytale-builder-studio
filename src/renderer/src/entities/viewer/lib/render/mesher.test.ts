import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { chunksAround, HytaleMesher } from './mesher'
import { packFiller, type HytaleVolume } from './prefab'

describe('chunksAround', () => {
  it('re-meshes only the chunk of a cell inside it', () => {
    expect([...chunksAround([40, 20, 40], [[5, 5, 5]])]).toEqual([0])
  })

  it('adds the chunks beside a cell on a chunk face', () => {
    // nx = 3, nz = 3: ids count x fastest, then z, then y. The cell is in chunk 9; east is 10, below is 0
    expect([...chunksAround([40, 20, 40], [[15, 16, 0]])].sort((a, b) => a - b)).toEqual([0, 9, 10])
  })

  it('ignores neighbours outside the grid', () => {
    expect([...chunksAround([16, 16, 16], [[0, 0, 0]])]).toEqual([0])
  })
})

describe('HytaleMesher', () => {
  it('culls buried emissive faces against cullData and skips non-zero filler cells', async () => {
    const palette = ['Empty', 'Rock_Stone', 'Furniture_Lantern']
    const full = new Uint16Array(27).fill(1)
    const center = (1 * 3 + 1) * 3 + 1
    full[center] = 2
    const onlyEmissive = new Uint16Array(27)
    onlyEmissive[center] = 2

    const sub: HytaleVolume = {
      min: [0, 0, 0],
      size: [3, 3, 3],
      anchor: [0, 0, 0],
      palette,
      blocks: onlyEmissive,
      rotations: new Uint8Array(27),
      fillers: new Uint16Array(27)
    }
    const mats = [0, 1, 2, 3].map(() => new THREE.MeshBasicMaterial())
    const group = new THREE.Group()

    await new HytaleMesher(sub, null, null, full).build(group, mats)
    expect(group.children).toHaveLength(0)

    // Uncover the top face: exactly 1 quad (4 vertices) should be emitted
    full[(2 * 3 + 1) * 3 + 1] = 0
    await new HytaleMesher(sub, null, null, full).build(group, mats)
    expect(group.children).toHaveLength(1)
    const mesh = group.children[0] as THREE.Mesh
    expect(mesh.geometry.getAttribute('position').count).toBe(4)

    // Mark the center cell as a filler cell: it must be skipped by the mesher
    sub.fillers[center] = packFiller(0, 1, 0)
    const fillerGroup = new THREE.Group()
    await new HytaleMesher(sub, null, null, full).build(fillerGroup, mats)
    expect(fillerGroup.children).toHaveLength(0)

    mats.forEach((m) => m.dispose())
    mesh.geometry.dispose()
  })
})
