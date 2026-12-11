import fs from 'node:fs'

export function loadTinyGo(file) {
  const bytes = fs.readFileSync(file)
  return WebAssembly.instantiate(bytes, {}).then(({ instance }) => {
    const e = instance.exports
    if (e._initialize) e._initialize()
    const memory = e.memory
    const bufPtr = e.buffer_ptr()
    const resPtr = e.result_ptr()
    const enc = new TextEncoder()
    const dec = new TextDecoder()
    let view = new Uint8Array(memory.buffer, bufPtr, 65536)
    return {
      raw: e,
      add(methodId, path, handler) {
        view = new Uint8Array(memory.buffer, bufPtr, 65536)
        const n = enc.encodeInto(path, view).written
        return e.add(methodId, n, handler)
      },
      finalize() { return e.finalize() },
      matchId(methodId, path) {
        view = new Uint8Array(memory.buffer, bufPtr, 65536)
        const n = enc.encodeInto(path, view).written
        return e.match_id(methodId, n)
      },
      encode(path) {
        view = new Uint8Array(memory.buffer, bufPtr, 65536)
        return enc.encodeInto(path, view).written
      },
      match(methodId, path) {
        view = new Uint8Array(memory.buffer, bufPtr, 65536)
        const n = enc.encodeInto(path, view).written
        const ok = e.match_path(methodId, n)
        if (!ok) return null
        const dv = new DataView(memory.buffer)
        let off = resPtr
        const count = dv.getUint32(off, true); off += 4
        const handlers = []
        for (let h = 0; h < count; h++) {
          const id = dv.getUint32(off, true); off += 4
          const pc = dv.getUint32(off, true); off += 4
          const params = {}
          for (let i = 0; i < pc; i++) {
            const np = dv.getUint32(off, true)
            const nl = dv.getUint32(off + 4, true)
            const vs = dv.getUint32(off + 8, true)
            const vl = dv.getUint32(off + 12, true)
            off += 16
            const name = dec.decode(new Uint8Array(memory.buffer, np, nl))
            const value = dec.decode(new Uint8Array(memory.buffer, bufPtr + vs, vl))
            params[name] = value
          }
          handlers.push({ id, params })
        }
        return { handlers, count, id: handlers[0] ? handlers[0].id : -1, params: handlers[0] ? handlers[0].params : {} }
      },
    }
  })
}
