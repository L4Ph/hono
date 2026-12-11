import { spawnSync } from 'node:child_process'
import fs from 'node:fs'

const compositions = process.env.COMPS ? process.env.COMPS.split(',') : ['static', 'dynamic', 'wildcard', 'mixed', 'shared', 'deep', 'regex', 'middleware', 'conflict']
const counts = process.env.COUNTS ? process.env.COUNTS.split(',').map(Number) : [10, 100, 1000, 10000]
const impls = process.env.IMPLS ? process.env.IMPLS.split(',') : ['js', 'rust', 'tinygo', 'moon', 'c', 'zig', 'as', 'wat']
const reps = +(process.env.REPS || 3)
const results = []
for (const impl of impls) {
  for (const composition of compositions) {
    for (const count of counts) {
      const slow = impl === 'as' || impl === 'c' || impl === 'zig'
      const N = slow ? (count >= 10000 ? 2000 : 20000) : (count >= 10000 ? 20000 : 200000)
      const t0 = Date.now()
      const r = spawnSync('node', ['--expose-gc', process.env.BENCH_ONE || '/tmp/smartrouter-bench/benchOne.bundle.mjs', impl, composition, String(count), String(N), String(reps)], { encoding: 'utf8', timeout: 180000 })
      const ms = Date.now() - t0
      if (r.status !== 0) {
        results.push({ impl, composition, count, N, error: (r.stderr || r.stdout || '').slice(-500), wallMs: ms })
        console.error('ERR', impl, composition, count, ms, (r.stderr || '').slice(-200))
      } else {
        const line = r.stdout.trim().split('\n').pop()
        try {
          const obj = JSON.parse(line)
          obj.wallMs = ms
          results.push(obj)
          console.error('OK', impl, composition, count, obj.ns + 'ns', 'id=' + obj.idNs, obj.buildMs + 'ms', ms + 'ms')
        } catch (e) {
          results.push({ impl, composition, count, N, error: 'bad json ' + line.slice(0, 200), wallMs: ms })
        }
      }
    }
  }
}
fs.writeFileSync(process.env.OUT || '/tmp/smartrouter-bench/results-isolated.json', JSON.stringify(results, null, 2))
console.log('wrote', results.length)
