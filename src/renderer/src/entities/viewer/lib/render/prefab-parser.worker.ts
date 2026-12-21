import { readPrefab, type HytaleVolume, type Vec3 } from './prefab'

export type PrefabWorkerRequest =
  { type: 'parse'; id: number; buffer: ArrayBuffer } | { type: 'cancel'; id: number }

export type PrefabWorkerResponse =
  | {
      type: 'ok'
      id: number
      min: Vec3
      size: Vec3
      anchor: Vec3
      palette: string[]
      blocks: Uint16Array
      rotations: Uint8Array
      fillers: Uint16Array
      fluidPalette?: string[]
      fluidIds?: Uint8Array
      fluidLevels?: Uint8Array
    }
  | { type: 'cancelled'; id: number }
  | { type: 'error'; id: number; message: string }

export type WorkerPost = (message: PrefabWorkerResponse, transfer?: Transferable[]) => void

export function volumeTransferList(v: HytaleVolume): Transferable[] {
  const transfer: Transferable[] = [v.blocks.buffer, v.rotations.buffer, v.fillers.buffer]
  if (v.fluidIds) transfer.push(v.fluidIds.buffer)
  if (v.fluidLevels) transfer.push(v.fluidLevels.buffer)
  return transfer
}

/** Pure worker message handler, exported so unit tests can exercise worker protocol directly. */
export async function handlePrefabWorkerRequest(
  req: PrefabWorkerRequest,
  post: WorkerPost,
  cancelled: Set<number>
): Promise<void> {
  if (req.type === 'cancel') {
    cancelled.add(req.id)
    return
  }
  if (cancelled.delete(req.id)) {
    post({ type: 'cancelled', id: req.id })
    return
  }
  try {
    const v = await readPrefab(req.buffer)
    if (cancelled.delete(req.id)) {
      post({ type: 'cancelled', id: req.id })
      return
    }
    post(
      {
        type: 'ok',
        id: req.id,
        min: v.min,
        size: v.size,
        anchor: v.anchor,
        palette: v.palette,
        blocks: v.blocks,
        rotations: v.rotations,
        fillers: v.fillers,
        ...(v.fluidPalette ? { fluidPalette: v.fluidPalette } : {}),
        ...(v.fluidIds ? { fluidIds: v.fluidIds } : {}),
        ...(v.fluidLevels ? { fluidLevels: v.fluidLevels } : {})
      },
      volumeTransferList(v)
    )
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
    onmessage: ((e: MessageEvent<PrefabWorkerRequest>) => void) | null
    postMessage: WorkerPost
  }
  const cancelled = new Set<number>()
  scope.onmessage = (e: MessageEvent<PrefabWorkerRequest>) => {
    void handlePrefabWorkerRequest(
      e.data,
      (msg, transfer) => {
        scope.postMessage(msg, transfer)
      },
      cancelled
    )
  }
}
