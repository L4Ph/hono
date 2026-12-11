import { SmartRouter } from '/home/katsuyuki-karasawa/git/hono/src/router/smart-router/index.ts'
import { RegExpRouter } from '/home/katsuyuki-karasawa/git/hono/src/router/reg-exp-router/index.ts'
import { TrieRouter } from '/home/katsuyuki-karasawa/git/hono/src/router/trie-router/index.ts'

export function createRouter() {
  return new SmartRouter({ routers: [new RegExpRouter(), new TrieRouter()] })
}

export function normalize(res) {
  const raw = res[0]
  if (!raw || raw.length === 0) return null
  const stash = res.length === 2 && Array.isArray(res[1]) ? res[1] : null
  const handlers = []
  for (const entry of raw) {
    const id = entry[0]
    let params
    if (stash) {
      params = {}
      const map = entry[1]
      for (const name of Object.keys(map)) {
        const v = stash[map[name]]
        params[name] = v === undefined ? '' : v
      }
    } else {
      params = entry[1] || {}
    }
    handlers.push({ id, params })
  }
  return { handlers, count: handlers.length, id: handlers[0].id, params: handlers[0].params }
}

export function match(router, method, path) {
  return normalize(router.match(method, path))
}
