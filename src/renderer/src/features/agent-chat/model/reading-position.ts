const MAX_READING_POSITIONS = 64
const MAX_SAVED_HEIGHTS_PER_THREAD = 1200

export interface ReadingPosition {
  stick: boolean
  scrollTop: number
  anchorKey: string | null
  anchorOffset: number
  heights: Map<string, number>
  /** Keys of the folds, step groups and rows the user opened. */
  open?: ReadonlySet<string>
}

const readingPositions = new Map<string, ReadingPosition>()

export function getReadingPosition(key: string): ReadingPosition | undefined {
  const found = readingPositions.get(key)
  if (!found) return undefined
  // Refresh LRU order on read
  readingPositions.delete(key)
  readingPositions.set(key, found)
  return found
}

export function saveReadingPosition(key: string, pos: ReadingPosition): void {
  const boundedHeights = new Map<string, number>()
  if (pos.heights.size <= MAX_SAVED_HEIGHTS_PER_THREAD) {
    for (const [k, v] of pos.heights) boundedHeights.set(k, v)
  } else {
    let skip = pos.heights.size - MAX_SAVED_HEIGHTS_PER_THREAD
    for (const [k, v] of pos.heights) {
      if (skip > 0) {
        skip--
        continue
      }
      boundedHeights.set(k, v)
    }
  }
  readingPositions.delete(key)
  readingPositions.set(key, { ...pos, heights: boundedHeights })
  while (readingPositions.size > MAX_READING_POSITIONS) {
    const oldest = readingPositions.keys().next().value
    if (oldest === undefined) break
    readingPositions.delete(oldest)
  }
}

export function clearReadingPosition(key: string): void {
  readingPositions.delete(key)
}

export function clearAllReadingPositions(): void {
  readingPositions.clear()
}
