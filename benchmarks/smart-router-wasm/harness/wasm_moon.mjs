import fs from 'node:fs'

export function loadMoon(file) {
  const bytes = fs.readFileSync(file)
  return WebAssembly.instantiate(bytes, {}, { builtins: ['js-string'], importedStringConstants: '_' }).then(({ instance }) => {
    const e = instance.exports
    return {
      add(method, path, handler) { return e.add(method, path, handler) },
      finalize() { return e.finalize() },
      matchId(method, path) { return e.route_match(method, path) },
      match(method, path) {
        const id = e.route_match(method, path)
        if (id < 0) return null
        const hc = e.handler_count()
        const handlers = []
        for (let h = 0; h < hc; h++) {
          const hid = e.handler_id(h)
          const pc = e.handler_param_count(h)
          const params = {}
          for (let i = 0; i < pc; i++) params[e.handler_param_name(h, i)] = e.handler_param_value(h, i)
          handlers.push({ id: hid, params })
        }
        return { handlers, count: hc, id: handlers[0] ? handlers[0].id : -1, params: handlers[0] ? handlers[0].params : {} }
      },
    }
  })
}
