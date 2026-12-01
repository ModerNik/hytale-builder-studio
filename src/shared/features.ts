// Feature flags shared between main and renderer processes.

/**
 * Gates the Build Location (`Site`) 3D world map tab, route, `world://` protocol, and `site:*` IPC
 * until Session 10 implements the Hytale `.region.bin` (`IndexedStorageFile` + Zstd + BSON) reader.
 */
export const ENABLE_HYTALE_WORLD_SITE = false
