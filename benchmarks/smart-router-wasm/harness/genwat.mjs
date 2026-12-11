import fs from 'node:fs'
import { genRoutes } from './gen.mjs'

function fnv(bytes) {
  let h = 2166136261 >>> 0
  for (const b of bytes) {
    h = (h ^ b) >>> 0
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}

export function genWat(composition, count, outFile) {
  if (composition !== 'static') throw new Error('WAT baseline supports static only')
  const routes = genRoutes('static', count)
  const entries = routes.map(([, p, id]) => ({ path: Buffer.from(p, 'utf8'), id }))

  let tsize = 16
  while (tsize < entries.length * 2) tsize *= 2
  const table = Buffer.alloc(tsize * 12)
  const data = []
  let off = 4096 + table.length + 16
  const pathBase = off
  for (const e of entries) {
    let slot = fnv(e.path) & (tsize - 1)
    while (table.readUInt32LE(slot * 12) !== 0) slot = (slot + 1) & (tsize - 1)
    table.writeUInt32LE(e.path.length, slot * 12)
    table.writeUInt32LE(e.id, slot * 12 + 4)
    table.writeUInt32LE(off, slot * 12 + 8)
    data.push(e.path)
    off += e.path.length
  }
  const dataBytes = Buffer.concat(data)
  const pages = Math.max(1, Math.ceil((pathBase + dataBytes.length) / 65536) + 1)
  const esc = (b) => [...b].map((x) => '\\' + x.toString(16).padStart(2, '0')).join('')
  const mask = tsize - 1

  const wat = `(module
  (memory (export "memory") ${pages})
  (func (export "buffer_ptr") (result i32) i32.const 1024)
  (func (export "result_ptr") (result i32) i32.const 2048)
  (func $match_path (export "match_path") (param $method i32) (param $len i32) (result i32)
    (local $i i32) (local $h i32) (local $slot i32) (local $e i32)
    (local $rlen i32) (local $id i32) (local $off i32) (local $j i32)
    (local $ok i32) (local $probe i32)
    (if (i32.ne (local.get $method) (i32.const 0)) (then (return (i32.const 0))))
    (local.set $h (i32.const 2166136261))
    (local.set $i (i32.const 0))
    (block $hdone
      (loop $hash
        (br_if $hdone (i32.ge_u (local.get $i) (local.get $len)))
        (local.set $h
          (i32.mul
            (i32.xor (local.get $h) (i32.load8_u (i32.add (i32.const 1024) (local.get $i))))
            (i32.const 16777619)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $hash)))
    (local.set $slot (i32.and (local.get $h) (i32.const ${mask})))
    (local.set $probe (i32.const 0))
    (block $miss
      (loop $probe_loop
        (br_if $miss (i32.ge_u (local.get $probe) (i32.const ${tsize})))
        (local.set $e (i32.add (i32.const 4096) (i32.mul (local.get $slot) (i32.const 12))))
        (local.set $rlen (i32.load (local.get $e)))
        (if (i32.eqz (local.get $rlen)) (then (br $miss)))
        (if (i32.eq (local.get $rlen) (local.get $len))
          (then
            (local.set $id (i32.load (i32.add (local.get $e) (i32.const 4))))
            (local.set $off (i32.load (i32.add (local.get $e) (i32.const 8))))
            (local.set $j (i32.const 0))
            (local.set $ok (i32.const 1))
            (block $cmpdone
              (loop $bytes
                (br_if $cmpdone (i32.ge_u (local.get $j) (local.get $rlen)))
                (if (i32.ne
                      (i32.load8_u (i32.add (i32.const 1024) (local.get $j)))
                      (i32.load8_u (i32.add (local.get $off) (local.get $j))))
                  (then (local.set $ok (i32.const 0)) (br $cmpdone)))
                (local.set $j (i32.add (local.get $j) (i32.const 1)))
                (br $bytes)))
            (if (i32.eq (local.get $ok) (i32.const 1))
              (then
                (i32.store (i32.const 2048) (i32.const 1))
                (i32.store (i32.const 2052) (local.get $id))
                (i32.store (i32.const 2056) (i32.const 0))
                (return (i32.const 1))))))
        (local.set $slot (i32.and (i32.add (local.get $slot) (i32.const 1)) (i32.const ${mask})))
        (local.set $probe (i32.add (local.get $probe) (i32.const 1)))
        (br $probe_loop)))
    (i32.const 0))
  (func (export "match_id") (param $method i32) (param $len i32) (result i32)
    (if (i32.eqz (call $match_path (local.get $method) (local.get $len))) (then (return (i32.const -1))))
    (i32.load (i32.const 2052)))
  (data (i32.const 4096) "${esc(table)}")
  (data (i32.const ${pathBase}) "${esc(dataBytes)}")
)
`
  fs.writeFileSync(outFile, wat)
  return { routes: entries.length, tsize, tableBytes: table.length, pathBytes: dataBytes.length, pages }
}

if (process.argv[1] && process.argv[1].endsWith('genwat.mjs')) {
  const info = genWat(process.argv[2] || 'static', +(process.argv[3] || 10), process.argv[4] || '/tmp/smartrouter-bench/wat/gen.wat')
  console.log(info)
}
