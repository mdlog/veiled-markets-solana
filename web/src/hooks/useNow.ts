import { useSyncExternalStore } from 'react'

// One shared clock for every countdown on the page (unix seconds), ticking once a second while visible.
let now = Math.floor(Date.now() / 1000)
const subs = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | null = null

function subscribe(fn: () => void) {
  subs.add(fn)
  if (!timer) {
    timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      now = Math.floor(Date.now() / 1000)
      subs.forEach((s) => s())
    }, 1000)
  }
  return () => {
    subs.delete(fn)
    if (subs.size === 0 && timer) {
      clearInterval(timer)
      timer = null
    }
  }
}

export function useNow(): number {
  return useSyncExternalStore(subscribe, () => now, () => now)
}
