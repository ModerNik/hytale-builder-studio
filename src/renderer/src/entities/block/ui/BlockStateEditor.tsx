// Hytale Block Inspector: header with icon, display name, block ID, optional multi-block footprint badge,
// and Hytale-native controls for State, VariantRotation-constrained Rotation, and Fluid overlay.
import { useId, type ReactElement } from 'react'
import { Star } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { NumberField } from '@/shared/ui/primitives/number-field'
import { Toggle } from '@/shared/ui/primitives/toggle'
import { SegmentedControl, SegmentedControlItem } from '@/shared/ui/primitives/toggle-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/shared/ui/primitives/select'
import type { Painter } from '@/entities/block/model/icons'
import {
  formatHytaleSelection,
  type BlockInfo,
  type FluidInfo,
  type HitboxBox
} from '@/entities/block/model/registry'
import type { EditFluid } from '@shared/hytale-edits'
import {
  footprintBounds,
  footprintOffsets,
  parseVariantRotation,
  rotationIndex,
  unpackRotation,
  verifyRotation
} from '@shared/hytale-math'
import { BlockIcon } from './BlockTile'

export interface BlockInspectorValue {
  state: string
  rot: number
  fluid: EditFluid | null
}

const YAW_LABELS = [
  { value: '0', label: 'N 0°' },
  { value: '1', label: 'W 90°' },
  { value: '2', label: 'S 180°' },
  { value: '3', label: 'E 270°' }
] as const

const QUARTER_LABELS = [
  { value: '0', label: '0°' },
  { value: '1', label: '90°' },
  { value: '2', label: '180°' },
  { value: '3', label: '270°' }
] as const

const DOUBLE_PIPE_OPTIONS = [
  { value: String(rotationIndex(0, 0)), label: '+Y Up' },
  { value: String(rotationIndex(0, 2)), label: '−Y Down' },
  { value: String(rotationIndex(0, 1)), label: '−Z North' },
  { value: String(rotationIndex(1, 1)), label: '−X West' },
  { value: String(rotationIndex(2, 1)), label: '+Z South' },
  { value: String(rotationIndex(3, 1)), label: '+X East' }
] as const

const ROW =
  'col-span-2 grid grid-cols-subgrid items-center @max-[22rem]/state:col-span-1 @max-[22rem]/state:gap-y-1'
const LABEL = 'truncate font-mono text-[0.8125rem] text-fg-secondary'

function RotationControls({
  variantRotation,
  rot,
  onChange,
  baseId
}: {
  variantRotation: string | undefined
  rot: number
  onChange: (rot: number) => void
  baseId: string
}): ReactElement | null {
  const vr = parseVariantRotation(variantRotation)
  if (vr === 'None') return null
  const verified = verifyRotation(rot, vr)
  const { yaw, pitch, roll } = unpackRotation(verified)

  if (vr === 'Wall') {
    return (
      <div className={ROW}>
        <span id={`${baseId}-rot`} className={LABEL}>
          facing
        </span>
        <SegmentedControl
          size="sm"
          aria-labelledby={`${baseId}-rot`}
          value={String(verified)}
          onValueChange={(v) => v && onChange(Number(v))}
          className="w-full"
        >
          <SegmentedControlItem value="0" className="min-w-0 px-1.5">
            0° N/S
          </SegmentedControlItem>
          <SegmentedControlItem value="1" className="min-w-0 px-1.5">
            90° E/W
          </SegmentedControlItem>
        </SegmentedControl>
      </div>
    )
  }

  if (vr === 'UpDown') {
    return (
      <div className={ROW}>
        <span id={`${baseId}-rot`} className={LABEL}>
          orientation
        </span>
        <SegmentedControl
          size="sm"
          aria-labelledby={`${baseId}-rot`}
          value={String(verified)}
          onValueChange={(v) => v && onChange(Number(v))}
          className="w-full"
        >
          <SegmentedControlItem value="0" className="min-w-0 px-1.5">
            Upright
          </SegmentedControlItem>
          <SegmentedControlItem value={String(rotationIndex(0, 2))} className="min-w-0 px-1.5">
            Flipped
          </SegmentedControlItem>
        </SegmentedControl>
      </div>
    )
  }

  if (vr === 'Pipe') {
    return (
      <div className={ROW}>
        <span id={`${baseId}-rot`} className={LABEL}>
          axis
        </span>
        <SegmentedControl
          size="sm"
          aria-labelledby={`${baseId}-rot`}
          value={String(verified)}
          onValueChange={(v) => v && onChange(Number(v))}
          className="w-full"
        >
          <SegmentedControlItem value="0" className="min-w-0 px-1.5">
            Y
          </SegmentedControlItem>
          <SegmentedControlItem value={String(rotationIndex(0, 1))} className="min-w-0 px-1.5">
            Z
          </SegmentedControlItem>
          <SegmentedControlItem value={String(rotationIndex(1, 1))} className="min-w-0 px-1.5">
            X
          </SegmentedControlItem>
        </SegmentedControl>
      </div>
    )
  }

  if (vr === 'DoublePipe') {
    return (
      <div className={ROW}>
        <span id={`${baseId}-rot`} className={LABEL}>
          direction
        </span>
        <Select value={String(verified)} onValueChange={(v) => onChange(Number(v))}>
          <SelectTrigger size="sm" aria-labelledby={`${baseId}-rot`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {DOUBLE_PIPE_OPTIONS.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>
                {opt.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    )
  }

  if (vr === 'NESW') {
    return (
      <div className={ROW}>
        <span id={`${baseId}-yaw`} className={LABEL}>
          yaw
        </span>
        <SegmentedControl
          size="sm"
          aria-labelledby={`${baseId}-yaw`}
          value={String(yaw)}
          onValueChange={(v) => v && onChange(rotationIndex(Number(v), 0, 0))}
          className="w-full"
        >
          {YAW_LABELS.map((opt) => (
            <SegmentedControlItem key={opt.value} value={opt.value} className="min-w-0 px-1.5">
              <span className="truncate">{opt.label}</span>
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
    )
  }

  if (vr === 'UpDownNESW') {
    return (
      <>
        <div className={ROW}>
          <span id={`${baseId}-yaw`} className={LABEL}>
            yaw
          </span>
          <SegmentedControl
            size="sm"
            aria-labelledby={`${baseId}-yaw`}
            value={String(yaw)}
            onValueChange={(v) => v && onChange(rotationIndex(Number(v), pitch, 0))}
            className="w-full"
          >
            {YAW_LABELS.map((opt) => (
              <SegmentedControlItem key={opt.value} value={opt.value} className="min-w-0 px-1.5">
                <span className="truncate">{opt.label}</span>
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>
        <div className={ROW}>
          <span id={`${baseId}-pitch`} className={LABEL}>
            vertical
          </span>
          <SegmentedControl
            size="sm"
            aria-labelledby={`${baseId}-pitch`}
            value={String(pitch === 2 ? 2 : 0)}
            onValueChange={(v) => v && onChange(rotationIndex(yaw, Number(v), 0))}
            className="w-full"
          >
            <SegmentedControlItem value="0" className="min-w-0 px-1.5">
              Upright
            </SegmentedControlItem>
            <SegmentedControlItem value="2" className="min-w-0 px-1.5">
              Inverted
            </SegmentedControlItem>
          </SegmentedControl>
        </div>
      </>
    )
  }

  // Debug (yaw + pitch) or All (yaw + pitch + roll)
  return (
    <>
      <div className={ROW}>
        <span id={`${baseId}-yaw`} className={LABEL}>
          yaw
        </span>
        <SegmentedControl
          size="sm"
          aria-labelledby={`${baseId}-yaw`}
          value={String(yaw)}
          onValueChange={(v) =>
            v && onChange(rotationIndex(Number(v), pitch, vr === 'All' ? roll : 0))
          }
          className="w-full"
        >
          {QUARTER_LABELS.map((opt) => (
            <SegmentedControlItem key={opt.value} value={opt.value} className="min-w-0 px-1.5">
              {opt.label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
      <div className={ROW}>
        <span id={`${baseId}-pitch`} className={LABEL}>
          pitch
        </span>
        <SegmentedControl
          size="sm"
          aria-labelledby={`${baseId}-pitch`}
          value={String(pitch)}
          onValueChange={(v) =>
            v && onChange(rotationIndex(yaw, Number(v), vr === 'All' ? roll : 0))
          }
          className="w-full"
        >
          {QUARTER_LABELS.map((opt) => (
            <SegmentedControlItem key={opt.value} value={opt.value} className="min-w-0 px-1.5">
              {opt.label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
      {vr === 'All' && (
        <div className={ROW}>
          <span id={`${baseId}-roll`} className={LABEL}>
            roll
          </span>
          <SegmentedControl
            size="sm"
            aria-labelledby={`${baseId}-roll`}
            value={String(roll)}
            onValueChange={(v) => v && onChange(rotationIndex(yaw, pitch, Number(v)))}
            className="w-full"
          >
            {QUARTER_LABELS.map((opt) => (
              <SegmentedControlItem key={opt.value} value={opt.value} className="min-w-0 px-1.5">
                {opt.label}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>
      )}
    </>
  )
}

export function BlockStateEditor({
  block,
  value,
  onChange,
  fluids = [],
  hitboxes,
  icons,
  color,
  favorite,
  onFavorite,
  className
}: {
  block: BlockInfo
  value: BlockInspectorValue
  onChange: (next: BlockInspectorValue) => void
  fluids?: readonly FluidInfo[]
  hitboxes?: Readonly<Record<string, readonly HitboxBox[]>>
  icons?: Painter
  color?: string | null
  favorite: boolean
  onFavorite: () => void
  className?: string
}): ReactElement {
  const base = useId()
  const states = block.states ?? []
  const stateValues = states.length ? ['default', ...states] : []
  const currentState = stateValues.includes(value.state) ? value.state : 'default'
  const activeFluid = value.fluid && value.fluid.name !== 'Empty' ? value.fluid : null
  const activeFluidDef = activeFluid ? fluids.find((f) => f.id === activeFluid.name) : undefined
  const fluidMaxLevel = activeFluidDef?.maxLevel ?? 8

  const boxes = block.hitboxType && hitboxes ? hitboxes[block.hitboxType] : undefined
  const fpCount = boxes ? footprintOffsets(boxes, value.rot).length : 1
  const fpSpan =
    fpCount > 1 && boxes
      ? (() => {
          const b = footprintBounds(boxes, value.rot)
          return `${b.max[0] - b.min[0] + 1}×${b.max[1] - b.min[1] + 1}×${b.max[2] - b.min[2] + 1}`
        })()
      : null

  return (
    <div className={cn('@container/state flex min-w-0 flex-col gap-3', className)}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex size-8 shrink-0 items-center justify-center">
          <BlockIcon
            icons={icons}
            state={formatHytaleSelection(block, value)}
            iconFile={block.icon}
            color={color}
          />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-base font-medium text-fg">{block.label}</span>
            {fpSpan && (
              <span className="shrink-0 rounded bg-surface-active px-1.5 py-0.5 font-mono text-2xs text-fg-secondary tabular-nums">
                {fpSpan}
              </span>
            )}
          </div>
          <div className="truncate font-mono text-[0.8125rem] text-fg-muted">{block.id}</div>
        </div>
        <Toggle
          size="sm"
          aria-label="Favorite"
          pressed={favorite}
          onPressedChange={onFavorite}
          className="data-[state=on]:text-primary-text"
        >
          <Star aria-hidden="true" className={cn(favorite && 'fill-current')} />
        </Toggle>
      </div>

      <div className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-2 @max-[22rem]/state:grid-cols-1 @max-[22rem]/state:gap-y-3">
        {stateValues.length > 0 && (
          <div className={ROW}>
            <span id={`${base}-state`} className={LABEL}>
              state
            </span>
            {stateValues.length <= 4 ? (
              <SegmentedControl
                size="sm"
                aria-labelledby={`${base}-state`}
                value={currentState}
                onValueChange={(v) => v && onChange({ ...value, state: v })}
                className="w-full"
              >
                {stateValues.map((s) => (
                  <SegmentedControlItem key={s} value={s} className="min-w-0 px-1.5">
                    <span className="truncate">{s}</span>
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            ) : (
              <Select value={currentState} onValueChange={(v) => onChange({ ...value, state: v })}>
                <SelectTrigger size="sm" aria-labelledby={`${base}-state`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {stateValues.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        )}

        <RotationControls
          variantRotation={block.variantRotation}
          rot={value.rot}
          onChange={(rot) => onChange({ ...value, rot })}
          baseId={base}
        />

        {fluids.length > 0 && (
          <>
            <div className={ROW}>
              <span id={`${base}-fluid`} className={LABEL}>
                fluid
              </span>
              <Select
                value={activeFluid?.name ?? 'none'}
                onValueChange={(v) => {
                  if (v === 'none') {
                    onChange({ ...value, fluid: null })
                  } else {
                    const def = fluids.find((f) => f.id === v)
                    onChange({
                      ...value,
                      fluid: { name: v, level: def?.maxLevel ?? 1 }
                    })
                  }
                }}
              >
                <SelectTrigger size="sm" aria-labelledby={`${base}-fluid`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  {fluids.map((f) => (
                    <SelectItem key={f.id} value={f.id}>
                      {f.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {activeFluid && fluidMaxLevel > 1 && (
              <div className={ROW}>
                <span id={`${base}-fluid-level`} className={LABEL}>
                  level
                </span>
                <NumberField
                  aria-labelledby={`${base}-fluid-level`}
                  value={activeFluid.level}
                  min={1}
                  max={fluidMaxLevel}
                  onValueChange={(lvl) =>
                    lvl !== null &&
                    onChange({
                      ...value,
                      fluid: { name: activeFluid.name, level: lvl }
                    })
                  }
                  className="w-28"
                />
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
