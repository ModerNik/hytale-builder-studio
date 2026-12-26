import { z } from 'zod'
import { LaneRefSchema, PermitSchema, VariantStartSchema } from '@shared/api'
import type { IpcContext } from '../index'
import type { Handle } from './guard'

/** Variant lanes. */
export function registerVariants(ctx: IpcContext, handle: Handle): void {
  const { variants } = ctx
  const none = z.undefined()
  handle('variants:start', VariantStartSchema, (v) => variants.start(v))
  handle('variants:send', LaneRefSchema.extend({ text: z.string().min(1) }), (a) =>
    variants.send(a.build, a.lane, a.text)
  )
  handle('variants:interrupt', LaneRefSchema, (a) => variants.interrupt(a.build, a.lane))
  handle('variants:close', z.string().min(1), (build) => variants.closeAll(build))
  handle('variants:state', none, () => variants.state())
  handle('variants:pending', none, () => variants.pending())
  handle('variants:permit', LaneRefSchema.extend({ permit: PermitSchema }), (a) =>
    variants.permit(a.build, a.lane, a.permit)
  )
}
