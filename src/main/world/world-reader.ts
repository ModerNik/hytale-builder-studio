// Hytale world save reader stub (.region.bin IndexedStorageFile + Zstd + BSON is implemented in Session 10).
// Preserves exported signatures for world-worker.ts and IPC wiring while Minecraft Anvil/NBT code is stripped.
import type { WorldDimension, WorldInfo } from '@shared/api'

const NOT_IMPLEMENTED =
  'Hytale world map reader (.region.bin) is disabled until Session 10 (ENABLE_HYTALE_WORLD_SITE = false)'

export function resolveRegionDir(_worldPath: string, _dim: WorldDimension): string | null {
  void _worldPath
  void _dim
  return null
}

export async function inspectWorld(_worldPath: string): Promise<WorldInfo> {
  void _worldPath
  throw new Error(NOT_IMPLEMENTED)
}

export async function ensureRegionSnapshot(
  _worldPath: string,
  _dim: WorldDimension,
  _rx: number,
  _rz: number,
  _cacheRoot: string
): Promise<null> {
  void _worldPath
  void _dim
  void _rx
  void _rz
  void _cacheRoot
  return null
}

export async function readLowresTile(
  _worldPath: string,
  _dim: WorldDimension,
  _rx: number,
  _rz: number,
  _cacheRoot: string
): Promise<Uint8Array | null> {
  void _worldPath
  void _dim
  void _rx
  void _rz
  void _cacheRoot
  return null
}

export async function readHiresChunk(
  _worldPath: string,
  _dim: WorldDimension,
  _cx: number,
  _cz: number,
  _cacheRoot: string
): Promise<Uint8Array | null> {
  void _worldPath
  void _dim
  void _cx
  void _cz
  void _cacheRoot
  return null
}
