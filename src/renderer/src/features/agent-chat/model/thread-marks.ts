// What the user did with a thread that no provider stores: settled it, or has not looked at how its last turn ended.
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { SessionRef } from '@shared/api'

export type Unread = { build: string; outcome: 'done' | 'failed' }
type Marks = { settled: Record<string, true>; unread: Record<string, Unread> } // by threadKey() in agent.ts

export const useThreadMarks = create<Marks>()(
  persist<Marks>(() => ({ settled: {}, unread: {} }), { name: 'agent-thread-marks', version: 1 })
)

export const sessionKey = (ref: SessionRef): string => `${ref.provider}:${ref.id}`

function mark<K extends keyof Marks>(kind: K, key: string, value: Marks[K][string] | null): void {
  const marks = useThreadMarks.getState()[kind]
  if (!value && !(key in marks)) return
  const next = { ...marks }
  if (value) next[key] = value
  else delete next[key]
  useThreadMarks.setState({ [kind]: next })
}
export const setSettled = (key: string, on: boolean): void => mark('settled', key, on || null)
export const setUnread = (key: string, unread: Unread | null): void => mark('unread', key, unread)
