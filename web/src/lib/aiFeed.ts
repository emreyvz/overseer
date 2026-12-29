// What the AI reports on its own, as it arrives over the websocket. Features subscribe to the kinds
// they own with onAi(); the feed itself is kept for the AI center.
import { writable } from 'svelte/store'
import type { AiMessage } from './types'

export const aiFeed = writable<AiMessage[]>([])

type Handler = (m: AiMessage) => void
const handlers = new Map<string, Set<Handler>>()

export function onAi(kind: string, fn: Handler): () => void {
  const set = handlers.get(kind) ?? new Set<Handler>()
  handlers.set(kind, set)
  set.add(fn)
  return () => { set.delete(fn) }
}

export function pushAi(m: AiMessage) {
  aiFeed.update((l) => [m, ...l].slice(0, 200))
  handlers.get(m.kind)?.forEach((fn) => fn(m))
}
