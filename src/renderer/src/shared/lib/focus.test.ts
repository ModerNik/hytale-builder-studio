import { expect, it } from 'vitest'
import { quietOpeningFocus } from './focus'

const field = (layer: object | null): Element => {
  const attrs = new Set<string>()
  return {
    closest: () => layer,
    setAttribute: (name: string) => attrs.add(name),
    removeAttribute: (name: string) => attrs.delete(name),
    hasAttribute: (name: string) => attrs.has(name)
  } as unknown as Element
}

it('hides the ring only on the element a layer focuses as it opens', () => {
  const on: Record<string, (e: unknown) => void> = {}
  quietOpeningFocus({
    addEventListener: (type: string, fn: (e: unknown) => void) => (on[type] = fn)
  } as unknown as Document)
  const focus = (target: Element): void => on.focusin({ target })
  const quiet = (el: Element): boolean => el.hasAttribute('data-quiet-focus')

  const page = field(null)
  focus(page)
  expect(quiet(page)).toBe(false)

  const layer = {}
  const [first, second] = [field(layer), field(layer)]
  focus(first)
  focus(first) // back from another window
  expect(quiet(first)).toBe(true)
  focus(second)
  expect([quiet(first), quiet(second)]).toEqual([false, false])
  focus(first)
  expect(quiet(first)).toBe(false)

  const reopened = field({})
  focus(reopened)
  on.keydown({ key: 'a' })
  expect(quiet(reopened)).toBe(true)
  on.keydown({ key: 'Tab' })
  expect(quiet(reopened)).toBe(false)
})
