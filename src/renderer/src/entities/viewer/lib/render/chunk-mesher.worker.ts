import {
  HytaleChunkMesherEngine,
  type BlockColorMap,
  type ChunkMeshResult,
  type HytaleChunkSliceInput
} from './mesher-core'
import type { SerializedHytaleResources } from './resources'

export type ChunkMesherWorkerRequest =
  | { type: 'initPack'; packId: string; resources: SerializedHytaleResources }
  | {
      type: 'mesh'
      id: number
      packId: string | null
      colors: BlockColorMap | null
      slice: HytaleChunkSliceInput
    }
  | { type: 'cancel'; id: number }

export type ChunkMesherWorkerResponse =
  | { type: 'ok'; id: number; result: ChunkMeshResult }
  | { type: 'cancelled'; id: number }
  | { type: 'error'; id: number; message: string }

export type MesherWorkerPost = (
  message: ChunkMesherWorkerResponse,
  transfer?: Transferable[]
) => void

export function chunkResultTransferList(result: ChunkMeshResult): Transferable[] {
  const list: Transferable[] = []
  for (const b of result.buckets) {
    if (b.vertices.byteLength > 0) list.push(b.vertices.buffer)
  }
  return list
}

/** Pure worker request handler, exported so unit tests can exercise the worker protocol directly. */
export function handleChunkMesherRequest(
  req: ChunkMesherWorkerRequest,
  engine: HytaleChunkMesherEngine,
  post: MesherWorkerPost,
  cancelled: Set<number>,
  state: { maxHandledId: number } = { maxHandledId: 0 }
): void {
  if (req.type === 'initPack') {
    engine.registerPack(req.resources)
    return
  }
  if (req.type === 'cancel') {
    if (req.id > state.maxHandledId) {
      cancelled.add(req.id)
      if (cancelled.size > 512) {
        for (const id of cancelled) {
          if (id <= state.maxHandledId) cancelled.delete(id)
        }
      }
    }
    return
  }
  if (req.id > state.maxHandledId) state.maxHandledId = req.id
  if (cancelled.delete(req.id)) {
    post({ type: 'cancelled', id: req.id })
    return
  }
  try {
    const result = engine.meshSlice(req.slice, req.packId, req.colors)
    if (cancelled.delete(req.id)) {
      post({ type: 'cancelled', id: req.id })
      return
    }
    post({ type: 'ok', id: req.id, result }, chunkResultTransferList(result))
  } catch (err) {
    if (cancelled.delete(req.id)) {
      post({ type: 'cancelled', id: req.id })
      return
    }
    post({
      type: 'error',
      id: req.id,
      message: err instanceof Error ? err.message : String(err)
    })
  }
}

if (typeof self !== 'undefined' && typeof window === 'undefined') {
  const scope = self as unknown as {
    onmessage: ((e: MessageEvent<ChunkMesherWorkerRequest>) => void) | null
    postMessage: MesherWorkerPost
  }
  const engine = new HytaleChunkMesherEngine()
  const cancelled = new Set<number>()
  const state = { maxHandledId: 0 }
  scope.onmessage = (e: MessageEvent<ChunkMesherWorkerRequest>) => {
    handleChunkMesherRequest(
      e.data,
      engine,
      (msg, transfer) => {
        scope.postMessage(msg, transfer)
      },
      cancelled,
      state
    )
  }
}
