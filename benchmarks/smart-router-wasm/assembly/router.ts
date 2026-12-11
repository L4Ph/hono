const MAX_ROUTES: i32 = 12000;
const MAX_SEGS: i32 = 12;
const MAX_PATH: i32 = 128;
const MAX_MW: i32 = 128;
const MAX_HANDLERS: i32 = 8;
const MAX_PARAMS: i32 = 16;

const KIND_STATIC: u8 = 0;
const KIND_PARAM: u8 = 1;
const KIND_REGEX: u8 = 2;
const KIND_WILDCARD: u8 = 3;

class Seg {
  kind: u8 = 0;
  re: u8 = 0;
  start: u16 = 0;
  len: u16 = 0;
  nameStart: u16 = 0;
  nameLen: u16 = 0;
}

class Route {
  method: u8 = 0;
  handler: u32 = 0;
  order: u32 = 0;
  pathLen: i32 = 0;
  keyLen: i32 = 0;
  segCount: i32 = 0;
  path: StaticArray<u8> = new StaticArray<u8>(0);
  segs: StaticArray<Seg> = new StaticArray<Seg>(0);
}

class Middleware {
  method: u8 = 0;
  handler: u32 = 0;
  order: u32 = 0;
  prefixLen: i32 = 0;
  prefix: StaticArray<u8> = new StaticArray<u8>(0);
}

class Param {
  namePtr: u32 = 0;
  nameLen: u32 = 0;
  valueStart: u32 = 0;
  valueLen: u32 = 0;
}

class HandlerOut {
  order: u32 = 0;
  handler: u32 = 0;
  paramCount: i32 = 0;
  params: StaticArray<Param> = new StaticArray<Param>(0);
}

const BUF = new StaticArray<u8>(65536);
const RESULT = new StaticArray<u32>(4096);
const ROUTES: Array<Route> = [];
const MWS: Array<Middleware> = [];
let nextOrder: u32 = 0;
const HSIZE: i32 = 65536;
const HEAD = new StaticArray<i32>(HSIZE);
const EHASH = new StaticArray<u32>(MAX_ROUTES);
const ENEXT = new StaticArray<i32>(MAX_ROUTES);
const BOUNDS = new StaticArray<i32>(MAX_SEGS + 1);
let fastReady: bool = false;

export function buffer_ptr(): u32 {
  return changetype<u32>(BUF);
}

export function result_ptr(): u32 {
  return changetype<u32>(RESULT);
}

function method_matches(rm: u8, m: u8): bool {
  return rm == m || rm == 2;
}

function bytes_eq_buf(b: StaticArray<u8>, a: StaticArray<u8>, bstart: i32, astart: i32, n: i32): bool {
  for (let i = 0; i < n; i++) {
    if (b[bstart + i] != a[astart + i]) return false;
  }
  return true;
}

function has_special(path: StaticArray<u8>, len: i32): bool {
  for (let i = 0; i < len; i++) {
    const c = path[i];
    if (c == 123 || c == 63) return true;
  }
  return false;
}

function parseRegex(path: StaticArray<u8>, start: i32, n: i32): i32 {
  if (n == 6 && path[start] == 91 && path[start+1] == 48 && path[start+2] == 45 && path[start+3] == 57 && path[start+4] == 93 && path[start+5] == 43) return 0;
  if (n == 6 && path[start] == 91 && path[start+1] == 97 && path[start+2] == 45 && path[start+3] == 122 && path[start+4] == 93 && path[start+5] == 43) return 1;
  if (n == 14 && path[start] == 91 && path[start+1] == 65 && path[start+2] == 45 && path[start+3] == 90 && path[start+4] == 97 && path[start+5] == 45 && path[start+6] == 122 && path[start+7] == 48 && path[start+8] == 45 && path[start+9] == 57 && path[start+10] == 95 && path[start+11] == 45 && path[start+12] == 93 && path[start+13] == 43) return 2;
  return -1;
}

function regexOK(kind: u8, path: StaticArray<u8>, start: i32, n: i32): bool {
  if (n == 0) return false;
  for (let i = 0; i < n; i++) {
    const c = path[start + i];
    if (kind == 0) {
      if (c < 48 || c > 57) return false;
    } else if (kind == 1) {
      if (c < 97 || c > 122) return false;
    } else {
      if (!((c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c == 95 || c == 45)) return false;
    }
  }
  return true;
}

function addOne(method: u32, path: StaticArray<u8>, plen: i32, handler: u32, order: u32): i32 {
  const r = new Route();
  r.method = method as u8;
  r.handler = handler;
  r.order = order;
  r.pathLen = plen;
  r.path = path;
  r.segCount = 0;
  r.keyLen = plen;
  let keySet = false;
  const segs = new StaticArray<Seg>(MAX_SEGS);
  let start = plen > 0 && path[0] == 47 ? 1 : 0;
  while (start < plen) {
    let end = start;
    while (end < plen && path[end] != 47) end++;
    if (end > start) {
      if (r.segCount >= MAX_SEGS) return -1;
      const s = new Seg();
      s.start = start as u16;
      s.len = (end - start) as u16;
      s.nameStart = 0;
      s.nameLen = 0;
      if (end - start == 1 && path[start] == 42) {
        s.kind = KIND_WILDCARD;
      } else if (path[start] == 58) {
        let open = start + 1;
        while (open < end && path[open] != 123) open++;
        s.nameStart = (start + 1) as u16;
        s.nameLen = (open - (start + 1)) as u16;
        if (open < end) {
          if (path[end - 1] != 125) return -1;
          const re = parseRegex(path, open + 1, end - open - 2);
          if (re < 0) return -1;
          s.kind = KIND_REGEX;
          s.re = re as u8;
        } else {
          s.kind = KIND_PARAM;
        }
      } else {
        s.kind = KIND_STATIC;
      }
      if (!keySet && s.kind != KIND_STATIC) {
        r.keyLen = start > 1 ? start - 1 : 1;
        keySet = true;
      }
      segs[r.segCount] = s;
      r.segCount++;
    }
    start = end + 1;
  }
  r.segs = segs;
  ROUTES.push(r);
  return 0;
}

function addVariants(method: u32, path: StaticArray<u8>, plen: i32, handler: u32, order: u32): i32 {
  let q = 0;
  for (let i = 0; i < plen; i++) {
    if (path[i] == 58 && (i == 0 || path[i - 1] == 47)) {
      let j = i;
      while (j < plen && path[j] != 47) j++;
      if (j > i && path[j - 1] == 63) q++;
    }
  }
  if (q == 0) return addOne(method, path, plen, handler, order);
  if (q > 4) return -1;
  const total = 1 << q;
  for (let mask = 0; mask < total; mask++) {
    const out = new StaticArray<u8>(MAX_PATH);
    let olen = 0;
    let bit = 0;
    let k = 0;
    while (k < plen) {
      if (path[k] == 47) {
        if (olen < MAX_PATH) out[olen++] = 47;
        k++;
        continue;
      }
      let j = k;
      while (j < plen && path[j] != 47) j++;
      const opt = path[k] == 58 && path[j - 1] == 63;
      if (opt) {
        if ((mask >> bit) & 1) {
          for (let x = k; x < j - 1; x++) if (olen < MAX_PATH) out[olen++] = path[x];
        } else if (olen > 0 && out[olen - 1] == 47) {
          olen--;
        }
        bit++;
      } else {
        for (let x = k; x < j; x++) if (olen < MAX_PATH) out[olen++] = path[x];
      }
      k = j;
    }
    if (mask == 0 && olen == 0) out[olen++] = 47;
    if (addOne(method, out, olen, handler, order) != 0) return -1;
  }
  return 0;
}

export function add(method: u32, pathLen: u32, handler: u32): i32 {
  if (method > 2) return -1;
  const plen: i32 = pathLen;
  if (plen >= MAX_PATH) return -1;
  const path = new StaticArray<u8>(plen);
  for (let i = 0; i < plen; i++) path[i] = BUF[i];
  const order = nextOrder;
  nextOrder++;
  if (method == 2 && plen > 0 && path[plen - 1] == 42) {
    if (MWS.length >= MAX_MW) return -1;
    let n = plen - 1;
    while (n > 0 && path[n - 1] == 47) n--;
    if (n == 0) { path[0] = 47; n = 1; }
    const prefix = new StaticArray<u8>(n);
    for (let i = 0; i < n; i++) prefix[i] = path[i];
    const mw = new Middleware();
    mw.method = method as u8;
    mw.handler = handler;
    mw.order = order;
    mw.prefixLen = n;
    mw.prefix = prefix;
    MWS.push(mw);
    return 0;
  }
  return addVariants(method, path, plen, handler, order);
}

function prefix_matches(mw: Middleware, pathLen: i32): bool {
  const plen = mw.prefixLen;
  if (plen == 1 && mw.prefix[0] == 47) return true;
  if (pathLen == plen && bytes_eq_buf(mw.prefix, BUF, 0, 0, plen)) return true;
  if (pathLen > plen && bytes_eq_buf(mw.prefix, BUF, 0, 0, plen) && BUF[plen] == 47) return true;
  return false;
}

function match_route(r: Route, method: u8, pathLen: i32, out: HandlerOut): bool {
  if (!method_matches(r.method, method)) return false;
  let start = pathLen > 0 && BUF[0] == 47 ? 1 : 0;
  out.paramCount = 0;
  for (let si = 0; si < r.segCount; si++) {
    const s = r.segs[si];
    if (s.kind == KIND_WILDCARD) return true;
    if (start > pathLen) return false;
    let end = start;
    while (end < pathLen && BUF[end] != 47) end++;
    if (s.kind == KIND_STATIC) {
      const slen = s.len as i32;
      if (end - start != slen) return false;
      if (!bytes_eq_buf(BUF, r.path, start, s.start as i32, slen)) return false;
    } else if (s.kind == KIND_REGEX) {
      if (!regexOK(s.re, BUF, start, end - start)) return false;
    } else {
      if (end == start) return false;
    }
    if (s.kind != KIND_STATIC && out.paramCount < MAX_PARAMS) {
      const p = new Param();
      p.namePtr = changetype<u32>(r.path) + (s.nameStart as u32);
      p.nameLen = s.nameLen as u32;
      p.valueStart = start as u32;
      p.valueLen = (end - start) as u32;
      out.params[out.paramCount] = p;
      out.paramCount++;
    }
    start = end < pathLen ? end + 1 : pathLen + 1;
  }
  return start > pathLen;
}

function hash_ptr(ptr: usize, n: i32): u32 {
  let h: u32 = 2166136261;
  for (let i = 0; i < n; i++) {
    h = (h ^ load<u8>(ptr + i)) * 16777619;
  }
  return h;
}

function bytes_eq_ptr(a: usize, b: usize, n: i32): bool {
  for (let i = 0; i < n; i++) {
    if (load<u8>(a + i) != load<u8>(b + i)) return false;
  }
  return true;
}

export function finalize(): i32 {
  for (let i = 0; i < HSIZE; i++) HEAD[i] = -1;
  for (let i = 0; i < ROUTES.length; i++) {
    const r = ROUTES[i];
    const h = hash_ptr(changetype<usize>(r.path), r.keyLen);
    const b = (h & (HSIZE - 1)) as i32;
    EHASH[i] = h;
    ENEXT[i] = HEAD[b];
    HEAD[b] = i;
  }
  fastReady = true;
  return 0;
}

export function match_path(method: u32, pathLen: u32): i32 {
  if (method > 2) return 0;
  const plen: i32 = pathLen;
  const out = new StaticArray<HandlerOut>(MAX_HANDLERS);
  let count = 0;
  for (let i = 0; i < MWS.length && count < MAX_HANDLERS; i++) {
    const mw = MWS[i];
    if (method_matches(mw.method, method as u8) && prefix_matches(mw, plen)) {
      const h = new HandlerOut();
      h.order = mw.order;
      h.handler = mw.handler;
      h.paramCount = 0;
      h.params = new StaticArray<Param>(MAX_PARAMS);
      out[count] = h;
      count++;
    }
  }
  if (fastReady) {
    let bn = 0;
    let pos = plen > 0 && BUF[0] == 47 ? 1 : 0;
    while (pos <= plen) {
      let end = pos;
      while (end < plen && BUF[end] != 47) end++;
      if (end > pos && bn < MAX_SEGS) {
        BOUNDS[bn] = end;
        bn++;
      }
      if (end >= plen) break;
      pos = end + 1;
    }
    for (let bi = bn - 1; bi >= 0 && count < MAX_HANDLERS; bi--) {
      const pl = BOUNDS[bi];
      const h = hash_ptr(changetype<usize>(BUF), pl);
      let e = HEAD[(h & (HSIZE - 1)) as i32];
      while (e >= 0 && count < MAX_HANDLERS) {
        const r = ROUTES[e];
        if (r.keyLen == pl && bytes_eq_ptr(changetype<usize>(BUF), changetype<usize>(r.path), pl)) {
          const ho = new HandlerOut();
          ho.order = r.order;
          ho.handler = r.handler;
          ho.paramCount = 0;
          ho.params = new StaticArray<Param>(MAX_PARAMS);
          if (match_route(r, method as u8, plen, ho)) {
            out[count] = ho;
            count++;
          }
        }
        e = ENEXT[e];
      }
    }
    if (plen > 0 && BUF[0] == 47 && (bn == 0 || BOUNDS[0] != 1) && count < MAX_HANDLERS) {
      const h = hash_ptr(changetype<usize>(BUF), 1);
      let e = HEAD[(h & (HSIZE - 1)) as i32];
      while (e >= 0 && count < MAX_HANDLERS) {
        const r = ROUTES[e];
        if (r.keyLen == 1 && r.path[0] == 47) {
          const ho = new HandlerOut();
          ho.order = r.order;
          ho.handler = r.handler;
          ho.paramCount = 0;
          ho.params = new StaticArray<Param>(MAX_PARAMS);
          if (match_route(r, method as u8, plen, ho)) {
            out[count] = ho;
            count++;
          }
        }
        e = ENEXT[e];
      }
    }
  } else {
    for (let i = 0; i < ROUTES.length && count < MAX_HANDLERS; i++) {
      const h = new HandlerOut();
      h.order = ROUTES[i].order;
      h.handler = ROUTES[i].handler;
      h.paramCount = 0;
      h.params = new StaticArray<Param>(MAX_PARAMS);
      if (match_route(ROUTES[i], method as u8, plen, h)) {
        out[count] = h;
        count++;
      }
    }
  }
  if (count == 0) return 0;
  for (let a = 1; a < count; a++) {
    const key = out[a];
    let b = a - 1;
    while (b >= 0 && out[b].order > key.order) {
      out[b + 1] = out[b];
      b--;
    }
    out[b + 1] = key;
  }
  RESULT[0] = count as u32;
  let off = 1;
  for (let i = 0; i < count; i++) {
    RESULT[off] = out[i].handler; off++;
    RESULT[off] = out[i].paramCount as u32; off++;
    for (let j = 0; j < out[i].paramCount; j++) {
      const p = out[i].params[j];
      RESULT[off] = p.namePtr; off++;
      RESULT[off] = p.nameLen; off++;
      RESULT[off] = p.valueStart; off++;
      RESULT[off] = p.valueLen; off++;
    }
  }
  return 1;
}

export function match_id(method: u32, pathLen: u32): i32 {
  if (match_path(method, pathLen) == 0) return -1;
  return RESULT[1] as i32;
}
