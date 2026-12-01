// The renderer module: the app imports it directly, and `npm run build:renderer-lib` bundles it (three included)
// for the engine's headless tools/render/viewer.html.
export * as THREE from 'three'
export { Renderer, PrefabObject, CameraManager, type Projection, type SSAOPreset } from './renderer'
export {
  loadResources,
  acquireResources,
  releaseResources,
  type HytaleBlockDef,
  type HytaleCatalog,
  type HytaleColorLight,
  type HytaleFluidDef,
  type HytaleResources,
  type HytaleTextureEntry,
  type Sprite,
  type UV
} from './resources'
export {
  EMPTY_BLOCK,
  readPrefab,
  createVolume,
  blockAt,
  setBlock,
  grow,
  isAir,
  packFiller,
  unpackFiller,
  resolveOrigin,
  type HytaleVolume,
  type Vec3
} from './prefab'
export { applyLook, DEFAULT_LOOK, type Look, type LookOptions, type Scene } from './look'
export { HytaleMesher, BUCKETS, chunksAround, type BlockColorMap } from './mesher'
