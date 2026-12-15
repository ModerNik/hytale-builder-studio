import type { CSSProperties, ReactElement } from 'react'
import { Button } from '@/shared/ui/primitives/button'
import { SegmentedControl, SegmentedControlItem } from '@/shared/ui/primitives/toggle-group'
import { Guidance, Specimen, Specimens } from '../specimen'

export const meta = { group: 'Display', title: 'Shapes and concentric corners' }

const RADII = [
  { token: 'xs', px: '4px', cls: 'rounded-xs', use: 'Checkboxes, swatches, inline marks' },
  { token: 'sm', px: '6px', cls: 'rounded-sm', use: 'Badges, Kbd, input/chip inner buttons' },
  {
    token: 'md',
    px: '8px',
    cls: 'rounded-md',
    use: 'Menu/segmented items, card-inset wells, tooltips'
  },
  {
    token: 'lg',
    px: '10px',
    cls: 'rounded-lg',
    use: 'Buttons, inputs, selects, tabs, chips, tracks'
  },
  { token: 'xl', px: '14px', cls: 'rounded-xl', use: 'Menus, select lists, viewer toolbars & HUD' },
  {
    token: '2xl',
    px: '16px',
    cls: 'rounded-2xl',
    use: 'Cards, settings panels, popovers, alerts, toasts'
  },
  { token: '3xl', px: '22px', cls: 'rounded-3xl', use: 'Dialogs, alert dialogs, shortcuts dialog' },
  {
    token: '4xl',
    px: '24px',
    cls: 'rounded-t-4xl',
    use: 'Bottom drawers and touch sheets (top corners)'
  },
  {
    token: 'full',
    px: '9999px',
    cls: 'rounded-full',
    use: 'Status dots, status pills, switches, progress'
  }
] as const

export default function ShapesSection(): ReactElement {
  return (
    <div className="flex flex-col gap-6">
      <Specimens>
        {RADII.map((r) => (
          <Specimen key={r.token} label={`${r.token} · ${r.px}`} className="w-40">
            <div className="flex w-full flex-col gap-1.5">
              <div
                className={`h-12 w-full border border-border-default bg-surface-raised ${r.cls}`}
              />
              <span className="text-xs text-fg-secondary">{r.use}</span>
            </div>
          </Specimen>
        ))}
      </Specimens>

      <Specimens>
        <Specimen label="Modal: 3xl (22) − p-3 (12) = lg (10)" className="w-72">
          <div className="flex w-full flex-col gap-3 rounded-3xl border border-border-default bg-surface-overlay p-3 shadow-lg">
            <div className="px-1 pt-1">
              <p className="text-base font-semibold text-fg">Modal corner</p>
              <p className="text-sm text-fg-secondary">
                Buttons align concentrically at 12px inset.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline">Cancel</Button>
              <Button>Confirm</Button>
            </div>
          </div>
        </Specimen>

        <Specimen label="Menu: xl (14) − p-1.5 (6) = md (8)" className="w-56">
          <div className="flex w-full flex-col gap-0.5 rounded-xl border border-border-default bg-surface-overlay p-1.5 shadow-lg">
            <div className="flex min-h-(--density-row) items-center rounded-md bg-primary-subtle/60 px-2.5 text-sm font-medium text-fg">
              Selected item
            </div>
            <div className="flex min-h-(--density-row) items-center rounded-md bg-surface-hover px-2.5 text-sm text-fg">
              Highlighted item
            </div>
          </div>
        </Specimen>

        <Specimen label="Card: 2xl (16) − p-2 (8) = md (8)" className="w-64">
          <div className="flex w-full flex-col gap-2 rounded-2xl border border-border-default/80 bg-surface-raised p-2">
            <div className="rounded-md border border-border-subtle bg-surface-sunken p-2.5 font-mono text-xs text-fg-secondary">
              Nested well / thumbnail
            </div>
          </div>
        </Specimen>

        <Specimen
          label="Toolbar: xl (14) − p-1 (4) = lg (10) − p-0.5 (2) = md (8)"
          className="w-64"
        >
          <div className="viewer-overlay inline-flex items-center gap-1 p-1">
            <SegmentedControl defaultValue="3d" size="sm">
              <SegmentedControlItem value="3d">3D</SegmentedControlItem>
              <SegmentedControlItem value="compare">Compare</SegmentedControlItem>
            </SegmentedControl>
            <Button size="sm">Export</Button>
          </div>
        </Specimen>

        <Specimen label="rounded-concentric helper" className="w-56">
          <div
            className="w-full rounded-2xl border border-border-default/80 bg-surface-raised p-2"
            style={{ '--r-outer': 'var(--radius-2xl)', '--r-pad': '0.5rem' } as CSSProperties}
          >
            <div className="rounded-concentric border border-border-subtle bg-surface-sunken px-3 py-2 text-xs text-fg-secondary">
              Derived from --r-outer − --r-pad
            </div>
          </div>
        </Specimen>
      </Specimens>

      <Guidance>
        Follow R_inner = max(xs, R_outer − padding). Cards rest flat with border-border-default/80;
        floating surfaces use border-border-default plus elevation shadow with a subtle top bevel.
      </Guidance>
    </div>
  )
}
