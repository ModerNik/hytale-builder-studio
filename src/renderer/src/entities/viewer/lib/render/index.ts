// The renderer module: the app imports it directly, and `npm run build:renderer-lib` bundles it (three included)
// for the engine's headless tools/render/viewer.html.
export * as THREE from 'three'
export { Renderer, PrefabObject, CameraManager, type Projection, type SSAOPreset } from './renderer'
export {
  loadResources,
  acquireResources,
  releaseResources,
  parseHexRgb,
  resolveFaceTint,
  type AtlasSprite,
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
  compileBlockyModel,
  type BlockyFaceUV,
  type BlockyModel,
  type BlockyNode,
  type BlockyShadingMode,
  type BlockyShape,
  type BlockyShapeSettings,
  type CompileBlockyModelOptions,
  type CompiledBlockyModel
} from './blockymodel'
export {
  rotationIndex,
  unpackRotation,
  rotationMatrix,
  applyRotationVec,
  applyRotationPoint,
  cardinalDirIndex,
  type Mat3
} from './rotations'
export {
  EMPTY_BLOCK,
  readPrefab,
  createVolume,
  blockAt,
  fluidAt,
  setBlock,
  grow,
  isAir,
  packFiller,
  unpackFiller,
  resolveOrigin,
  type HytaleVolume,
  type Vec3
} from './prefab'
export {
  parsePrefab,
  PrefabParserPool,
  getDefaultPrefabParser,
  disposePrefabParser,
  isAbortError,
  type PrefabParser,
  type ParsePrefabOptions,
  type ParserWorkerLike,
  type PrefabParserPoolOptions,
  type PrefabParserStats
} from './prefab-worker'
export { applyLook, DEFAULT_LOOK, type Look, type LookOptions, type Scene } from './look'
export {
  HytaleMesher,
  BUCKETS,
  chunksAround,
  disposeChunkGeometry,
  type BlockColorMap,
  type MesherBuildOptions
} from './mesher'
export {
  ChunkMesherPool,
  getDefaultChunkMesher,
  disposeChunkMesher,
  computeChunkPriority,
  extractCameraHint,
  type ChunkMesher,
  type ChunkPriorityHint,
  type ChunkMesherPoolOptions,
  type ChunkMesherStats,
  type MesherWorkerLike
} from './mesher-worker'
