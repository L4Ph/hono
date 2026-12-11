import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { genRoutes, genRequests, shuffle } from './gen.mjs'
import { genWat } from './genwat.mjs'
import { loadRust } from './wasm_rust.mjs'
import { loadTinyGo } from './wasm_tinygo.mjs'
import { loadMoon } from './wasm_moon.mjs'
import { createRouter, normalize } from './jsref.mjs'

const ROOT = process.env.SMARTROUTER_ROOT || '/tmp/smartrouter-bench'
const MOON = process.env.MOONBIT_DIR || '/tmp/moonrouter'
const WASM_AS = process.env.WASM_AS || '/tmp/routerbench/as/node_modules/.bin/wasm-as'

const [impl, composition, countStr, nStr, repsStr] = process.argv.slice(2)
const count = +countStr
const N = +nStr
const reps = +repsStr
const routes = genRoutes(composition, count)
const requests = shuffle(genRequests(routes), 42)

function median(a) {
  const b = [...a].sort((x, y) => x - y)
  return b[Math.floor(b.length / 2)]
}
function rss() { return process.memoryUsage().rss / 1048576 }
function bench(fn) {
  for (let i = 0; i < Math.min(20000, requests.length * 3); i++) fn(requests[i % requests.length])
  const runs = []
  let sum = 0
  for (let r = 0; r < reps; r++) {
    const t0 = performance.now()
    let s = 0
    for (let i = 0; i < N; i++) s += fn(requests[i % requests.length]) ? 1 : 0
    const t1 = performance.now()
    runs.push(((t1 - t0) * 1e6) / N)
    sum = s
  }
  return { ns: median(runs), runs, sum }
}

const baseRss = rss()
let addMs = 0, buildMs = 0, fin = null, full, id = null, memory = null, active = null
const t0 = performance.now()
if (impl === 'js') {
  const r = createRouter()
  for (const [m, p, hid] of routes) r.add(m, p, hid)
  const t1 = performance.now()
  normalize(r.match('GET', requests[0]))
  const t2 = performance.now()
  addMs = t1 - t0; buildMs = t2 - t1
  try { active = r.activeRouter.name } catch {}
  full = bench((p) => r.match('GET', p))
} else if (impl === 'rust') {
  const r = await loadRust(`${ROOT}/rust/target/wasm32-unknown-unknown/release/smartrouter_rs.wasm`)
  for (const [m, p, hid] of routes) r.add(m === 'GET' ? 0 : m === 'POST' ? 1 : 2, p, hid)
  const t1 = performance.now()
  fin = r.finalize()
  const t2 = performance.now()
  addMs = t1 - t0; buildMs = t2 - t1
  memory = r.raw.memory.buffer.byteLength
  full = bench((p) => r.match(0, p))
  id = bench((p) => r.raw.match_id(0, r.encode(p)))
} else if (impl === 'tinygo') {
  const r = await loadTinyGo(`${ROOT}/tinygo/smartrouter.wasm`)
  for (const [m, p, hid] of routes) r.add(m === 'GET' ? 0 : m === 'POST' ? 1 : 2, p, hid)
  const t1 = performance.now()
  fin = r.finalize()
  const t2 = performance.now()
  addMs = t1 - t0; buildMs = t2 - t1
  memory = r.raw.memory.buffer.byteLength
  full = bench((p) => r.match(0, p))
  id = bench((p) => r.matchId(0, p))
} else if (impl === 'wat') {
  if (composition !== 'static') throw new Error('WAT static only')
  const watPath = `${ROOT}/wat/gen-${count}.wat`
  const wasmPath = `${ROOT}/wat/gen-${count}.wasm`
  genWat('static', count, watPath)
  const t1 = performance.now()
  fs.mkdirSync(`${ROOT}/wat`, { recursive: true })
  execFileSync(WASM_AS, [watPath, '-o', wasmPath])
  const t2 = performance.now()
  addMs = 0; buildMs = t2 - t1; fin = 0
  const { instance } = await WebAssembly.instantiate(fs.readFileSync(wasmPath), {})
  const e = instance.exports
  const bufPtr = e.buffer_ptr(); const resPtr = e.result_ptr()
  const enc = new TextEncoder()
  let view = new Uint8Array(e.memory.buffer, bufPtr, 65536)
  const match = (p) => {
    view = new Uint8Array(e.memory.buffer, bufPtr, 65536)
    const n = enc.encodeInto(p, view).written
    const ok = e.match_path(0, n)
    if (!ok) return null
    const dv = new DataView(e.memory.buffer)
    const hc = dv.getUint32(resPtr, true)
    const id = dv.getUint32(resPtr + 4, true)
    return { handlers: [{ id, params: {} }], count: hc, id, params: {} }
  }
  const matchId = (p) => {
    view = new Uint8Array(e.memory.buffer, bufPtr, 65536)
    const n = enc.encodeInto(p, view).written
    return e.match_id(0, n)
  }
  memory = e.memory.buffer.byteLength
  full = bench(match)
  id = bench(matchId)
} else if (impl === 'as') {
  const r = await loadRust(`${ROOT}/assembly/router.wasm`, { env: { abort() { throw new Error('abort') } } })
  for (const [m, p, hid] of routes) r.add(m === 'GET' ? 0 : m === 'POST' ? 1 : 2, p, hid)
  const t1 = performance.now()
  fin = r.finalize()
  const t2 = performance.now()
  addMs = t1 - t0; buildMs = t2 - t1
  memory = r.raw.memory.buffer.byteLength
  full = bench((p) => r.match(0, p))
  id = bench((p) => r.raw.match_id(0, r.encode(p)))
} else if (impl === 'zig') {
  const r = await loadRust(`${ROOT}/zig/router.wasm`)
  for (const [m, p, hid] of routes) r.add(m === 'GET' ? 0 : m === 'POST' ? 1 : 2, p, hid)
  const t1 = performance.now()
  fin = r.finalize()
  const t2 = performance.now()
  addMs = t1 - t0; buildMs = t2 - t1
  memory = r.raw.memory.buffer.byteLength
  full = bench((p) => r.match(0, p))
  id = bench((p) => r.raw.match_id(0, r.encode(p)))
} else if (impl === 'c') {
  const r = await loadRust(`${ROOT}/c/router.wasm`)
  for (const [m, p, hid] of routes) r.add(m === 'GET' ? 0 : m === 'POST' ? 1 : 2, p, hid)
  const t1 = performance.now()
  fin = r.finalize()
  const t2 = performance.now()
  addMs = t1 - t0; buildMs = t2 - t1
  memory = r.raw.memory.buffer.byteLength
  full = bench((p) => r.match(0, p))
  id = bench((p) => r.raw.match_id(0, r.encode(p)))
} else if (impl === 'moon') {
  const r = await loadMoon(`${MOON}/_build/wasm-gc/release/build/moonrouter.wasm`)
  for (const [m, p, hid] of routes) r.add(m, p, hid)
  const t1 = performance.now()
  fin = r.finalize()
  const t2 = performance.now()
  addMs = t1 - t0; buildMs = t2 - t1
  full = bench((p) => r.match('GET', p))
  id = bench((p) => r.matchId('GET', p))
} else {
  throw new Error('unknown impl')
}
const setupRss = rss()
const benchRss = rss()
console.log(JSON.stringify({
  impl, composition, count, N, reps,
  addMs: +addMs.toFixed(3), buildMs: +buildMs.toFixed(3), fin, active,
  ns: +full.ns.toFixed(1), idNs: id ? +id.ns.toFixed(1) : null,
  sum: full.sum, runs: full.runs.map((x) => +x.toFixed(1)),
  memoryBytes: memory, rssSetupMB: +(setupRss - baseRss).toFixed(1), rssBenchMB: +(benchRss - baseRss).toFixed(1),
}))
