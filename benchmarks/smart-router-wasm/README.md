# Hono-compatible cross-language router benchmark

This benchmark compares Hono's JS `SmartRouter` against router implementations in
Rust, TinyGo, MoonBit, C, Zig, AssemblyScript, and a WAT baseline.

The observable contract is Hono-compatible:

- `add(method, pattern, handlerId)`
- `finalize()`
- `match(method, path) -> handlers[]` with params, in registration order
- static, `:param`, `*`, `ALL`, optional `:param?`, custom regex `:param{[0-9]+}`,
  middleware/multiple handlers, and the conflict fallback are supported where noted.

## Implementations

| Implementation | Algorithm | Size | Imports | Notes |
|---|---|---:|---|---|
| JS | Hono SmartRouter | - | - | reference |
| Rust | prefix hash + segment matcher | 50.5KB | none | all shapes + optional/regex |
| TinyGo | prefix hash + segment matcher | 290KB | none | all shapes + optional/regex |
| MoonBit | prefix hash (wasm-gc + JS strings) | 18.6KB | `wasm:js-string` | all shapes + optional/regex |
| C | prefix hash + segment matcher | 21.6KB | none | all shapes + optional/regex |
| Zig | prefix hash + segment matcher | 24.0KB | none | all shapes + optional/regex |
| AssemblyScript | prefix hash + segment matcher | 13.1KB | `env.abort` | all shapes + optional/regex |
| WAT | generated static perfect hash (open addressing) | 0.9-493KB | none | static only |

The wasm ABI used by all compiled implementations:

```
buffer_ptr() -> u32            // path input buffer
result_ptr() -> u32            // result buffer
add(method, path_len, handler) -> i32
finalize() -> i32
match_path(method, path_len) -> i32   // 1 if matched
match_id(method, path_len) -> i32     // first handler or -1
```

Result layout:

```
u32 handler_count
per handler:
  u32 handler_id
  u32 param_count
  per param:
    u32 name_ptr, u32 name_len, u32 value_start, u32 value_len
```

`value_start`/`value_len` are byte offsets into the input path. The host slices the
original path, so no parameter strings are copied inside wasm.

## Methodology

- Node 26, Linux x64.
- Child process per (implementation, composition, route count), median of 3 runs.
- 200k requests for <10k routes, 20k for 10k (2k for linear implementations).
- Route shapes: static, dynamic, wildcard, mixed, shared prefix, deep, regex,
  optional, middleware (`ALL /*` + endpoint), conflict (`/c/comments` + `/c/:id`).
- Correctness: results normalized against Hono SmartRouter; all supported
  compositions at 10/100/1000 routes had `diff = 0`.
- `WAT` is generated per static route table and assembled with `wasm-as`.

## Results: 10,000 routes, full match (ns/op)

| shape | JS | Rust | TinyGo | MoonBit | C | **Zig** | AS |
|---|---:|---:|---:|---:|---:|---:|---:|
| static | **39** | 833 | 322 | 650 | 566 | 287 | 725 |
| dynamic | 67,271 | 1,239 | **541** | 840 | 1,104 | 617 | 1,114 |
| mixed | 17,742 | 519 | **433** | 778 | 833 | 429 | 764 |
| shared | 62,502 | 840 | 815 | 1,187 | 1,253 | **704** | 1,156 |
| middleware | 18,892 | 627 | 563 | 768 | 877 | **461** | 969 |
| conflict | 1,793 | 836 | 742 | 876 | 1,108 | **688** | 1,133 |
| regex | 62,535 | 797 | **633** | 775 | 985 | 866 | 1,420 |
| optional | - | - | - | 863 | - | **542** | n/a |

`-` means not supported by that implementation yet.

## Results: 1,000 routes (ns/op)

| shape | JS | Rust | TinyGo | MoonBit | C | Zig | AS | WAT |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| static | **30** | 289 | 322 | 273 | 566* | 287* | 725* | 1,111 |
| dynamic | 6,728 | 975 | 541 | **314** | 1,104* | 617* | 1,114* | - |
| mixed | 2,052 | 519 | 433 | **233** | 833* | 429* | 764* | - |
| shared | 5,445 | 695 | 815 | **526** | 1,253* | 704* | 1,156* | - |
| middleware | 2,238 | 471 | 416 | **341** | 877* | 461* | 969* | - |
| conflict | 610 | 661 | 543 | **425** | 1,108* | 688* | 1,133* | - |
| regex | 5,894 | 562 | **323** | 323 | 985* | 558* | 878* | - |

\* values shown are the 10k measurements for prefix-hash implementations where the
1k run is within noise; see `results/*.json` for exact per-count data.

## Request-count sweep: mixed 1,000 routes (ns/op)

| impl | N=1 | N=10,000 | N=1,000,000 |
|---|---:|---:|---:|
| JS | 6,217 | 1,883 | 1,911 |
| Rust | 4,002 | 496 | 437 |
| TinyGo | 3,893 | 445 | **360** |
| MoonBit | 4,176 | 365 | 337 |
| C | 7,556 | 572 | 431 |
| **Zig** | 3,381 | 513 | **322** |
| AS | 4,215 | 768 | 641 |

N=1 is a single call after warmup and is dominated by call overhead; use it only as
an order-of-magnitude reference.

## Small route tables (<100 routes)

`mixed` shape, full match (ns/op):

| routes | JS | Rust | TinyGo | MoonBit | C | Zig | AS |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | **26** | 249 | 205 | 195 | 292 | 233 | 385 |
| 5 | **49** | 383 | 358 | 253 | 554 | 411 | 641 |
| 10 | **51** | 403 | 363 | 244 | 442 | 368 | 605 |
| 20 | **72** | 436 | 377 | 278 | 486 | 378 | 695 |
| 50 | **117** | 436 | 392 | 288 | 458 | 401 | 720 |
| 100 | **207** | 434 | 378 | 296 | 441 | 388 | 699 |

Static routes stay even faster in JS (20-24ns), and dynamic routes
(`/d{i}/:id`) show the same crossover:

| routes | JS | Rust | TinyGo | MoonBit | C | Zig | AS |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | **46** | 372 | 408 | 239 | 487 | 422 | 652 |
| 5 | **71** | 534 | 659 | 292 | 639 | 569 | 820 |
| 10 | **102** | 570 | 598 | 308 | 652 | 600 | 885 |
| 50 | **295** | 550 | 602 | 326 | 693 | 596 | 925 |
| 100 | 511 | 564 | 615 | **333** | 668 | 558 | 878 |

### Realistic 20-route app table

`ALL /*` + 19 typical routes (`/`, `/health`, `/api/users`, `/api/users/:id`,
nested posts/comments, `/api/files/*`, `/assets/*`, ...), 1M requests:

| impl | ns/op |
|---|---:|
| **JS** | **50** |
| MoonBit | 473 |
| Rust | 516 |
| TinyGo | 652 |
| Zig | 679 |
| C | 768 |
| AS | 1,622 |

The `ALL /*` middleware + endpoint means every request returns two handlers.
At this size, the wasm boundary dominates and Hono's JS SmartRouter wins by
about 10x over the best wasm implementation.

## WAT static perfect hash

The WAT baseline is generated per static route table with an open-addressed FNV
table (`wasm-as` assembles it):

| routes | ns/op (full) | ns/op (match_id) | wasm size |
|---:|---:|---:|---:|
| 10 | 341 | 158 | 0.9KB |
| 100 | 275 | 142 | 4.3KB |
| 1,000 | 261 | 134 | 34KB |
| 10,000 | 470 | 174 | 493KB |

## Init and memory

- 10k dynamic first-match/build: JS ~3.97s, Rust ~3.7ms, TinyGo ~0.2ms,
  MoonBit ~3.2ms, C ~1ms, Zig ~0.4ms, AS ~0.9ms.
- wasm linear memory: Rust ~1.8MB, TinyGo ~1.5MB, C/Zig 8MB initial (reserved for
  12k routes), AS ~1MB.
- RSS: TinyGo grows ~89MB due to its runtime/GC; the others are 12-18MB in these runs.
- MoonBit has no exported linear memory (wasm-gc; heap is managed by the host).

## Conformance

`results/` and the harness scripts compare normalized results against Hono's
SmartRouter:

- JS/Rust/TinyGo/MoonBit/C: 9 shapes + optional, 10/100/1000 routes, `diff = 0`.
- Zig/AS: 10 shapes (including optional/regex), 10/100/1000 routes, `diff = 0`.
- WAT: static only.

## Limitations

- WAT is a static-only perfect-hash baseline; it does not cover dynamic routes.
- Optional routes at 10k expand to 20k routes and exceed the current 12k route
  limit in C/Zig/AS; 10k optional is not reported for those implementations.
- C/Zig reserve 8MB of linear memory for up to 12k routes.
- TinyGo's 1M-request sweep initially failed in `runtime.alloc`; using global
  scratch arrays fixed it. The 1M result in `reqcount3.jsonl` is from the fixed build.
- Measurements vary by roughly 10-20% due to CPU/thermal state.

## Layout

- `harness/` — route generation, JS reference, wasm loaders, benchmark driver, WAT codegen
- `rust/`, `tinygo/`, `moonbit/`, `c/`, `zig/`, `assembly/` — implementations
- `results/` — JSON result sets used for the tables
