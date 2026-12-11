const MAX_ROUTES = 12000;
const MAX_SEGS = 12;
const MAX_PATH = 128;
const MAX_MW = 128;
const MAX_HANDLERS = 8;
const MAX_PARAMS = 16;

const KIND_STATIC: u8 = 0;
const KIND_PARAM: u8 = 1;
const KIND_REGEX: u8 = 2;
const KIND_WILDCARD: u8 = 3;

const Seg = struct {
    kind: u8,
    re: u8,
    start: u16,
    len: u16,
    name_start: u16,
    name_len: u16,
};

const Route = struct {
    method: u8,
    handler: u32,
    order: u32,
    key_len: u16,
    seg_count: u16,
    path: [MAX_PATH]u8,
    segs: [MAX_SEGS]Seg,
};

const Middleware = struct {
    method: u8,
    handler: u32,
    order: u32,
    prefix_len: u16,
    prefix: [MAX_PATH]u8,
};

const Param = struct {
    name_ptr: u32,
    name_len: u32,
    value_start: u32,
    value_len: u32,
};

const HandlerOut = struct {
    order: u32,
    handler: u32,
    param_count: u32,
    params: [MAX_PARAMS]Param,
};

var buf: [65536]u8 = undefined;
var result: [4096]u32 = undefined;
var routes: [MAX_ROUTES]Route = undefined;
var middlewares: [MAX_MW]Middleware = undefined;
var route_count: u32 = 0;
var mw_count: u32 = 0;
var next_order: u32 = 0;
const HSIZE = 65536;
const HEntry = struct { hash: u32, next: i32, route: i32 };
var head: [HSIZE]i32 = undefined;
var hentries: [MAX_ROUTES]HEntry = undefined;
var hcount: i32 = 0;
var fast_ready: bool = false;

fn bytes_eq(a: [*]const u8, b: [*]const u8, n: usize) bool {
    var i: usize = 0;
    while (i < n) : (i += 1) {
        if (a[i] != b[i]) return false;
    }
    return true;
}

fn regex_ok(kind: u8, p: [*]const u8, n: usize) bool {
    if (n == 0) return false;
    var i: usize = 0;
    while (i < n) : (i += 1) {
        const c = p[i];
        if (kind == 0) {
            if (c < '0' or c > '9') return false;
        } else if (kind == 1) {
            if (c < 'a' or c > 'z') return false;
        } else {
            if (!((c >= 'a' and c <= 'z') or (c >= 'A' and c <= 'Z') or (c >= '0' and c <= '9') or c == '_' or c == '-')) return false;
        }
    }
    return true;
}

fn parse_regex(p: [*]const u8, n: usize) i32 {
    if (n == 6 and p[0] == '[' and p[1] == '0' and p[2] == '-' and p[3] == '9' and p[4] == ']' and p[5] == '+') return 0;
    if (n == 6 and p[0] == '[' and p[1] == 'a' and p[2] == '-' and p[3] == 'z' and p[4] == ']' and p[5] == '+') return 1;
    if (n == 14 and p[0] == '[' and p[1] == 'A' and p[2] == '-' and p[3] == 'Z' and p[4] == 'a' and p[5] == '-' and p[6] == 'z' and p[7] == '0' and p[8] == '-' and p[9] == '9' and p[10] == '_' and p[11] == '-' and p[12] == ']' and p[13] == '+') return 2;
    return -1;
}

fn parse_and_add(method: u8, path: []const u8, handler: u32, order: u32) i32 {
    if (route_count >= MAX_ROUTES or path.len >= MAX_PATH) return -1;
    const r = &routes[route_count];
    r.method = method;
    r.handler = handler;
    r.order = order;
    r.seg_count = 0;
    r.key_len = @intCast(path.len);
    var key_set = false;
    var i: usize = 0;
    while (i < path.len) : (i += 1) r.path[i] = path[i];
    var start: usize = 0;
    if (path.len > 0 and path[0] == '/') start = 1;
    while (start < path.len) {
        var end = start;
        while (end < path.len and path[end] != '/') : (end += 1) {}
        if (end > start) {
            if (r.seg_count >= MAX_SEGS) return -1;
            const s = &r.segs[r.seg_count];
            r.seg_count += 1;
            s.start = @intCast(start);
            s.len = @intCast(end - start);
            s.name_start = 0;
            s.name_len = 0;
            s.re = 0;
            if (end - start == 1 and path[start] == '*') {
                s.kind = KIND_WILDCARD;
            } else if (path[start] == ':') {
                var open = start + 1;
                while (open < end and path[open] != '{') : (open += 1) {}
                s.name_start = @intCast(start + 1);
                s.name_len = @intCast(open - (start + 1));
                if (open < end) {
                    if (path[end - 1] != '}') return -1;
                    const re = parse_regex(path.ptr + open + 1, end - open - 2);
                    if (re < 0) return -1;
                    s.kind = KIND_REGEX;
                    s.re = @intCast(re);
                } else {
                    s.kind = KIND_PARAM;
                }
            } else {
                s.kind = KIND_STATIC;
            }
            if (!key_set and s.kind != KIND_STATIC) {
                r.key_len = @intCast(if (start > 1) start - 1 else 1);
                key_set = true;
            }
        }
        start = end + 1;
    }
    route_count += 1;
    return 0;
}

fn add_path(method: u8, path: []const u8, handler: u32, order: u32) i32 {
    var q: usize = 0;
    var i: usize = 0;
    while (i < path.len) : (i += 1) {
        if (path[i] == ':' and (i == 0 or path[i - 1] == '/')) {
            var j = i;
            while (j < path.len and path[j] != '/') : (j += 1) {}
            if (j > i and path[j - 1] == '?') q += 1;
        }
    }
    if (q == 0) return parse_and_add(method, path, handler, order);
    if (q > 4) return -1;
    var mask: usize = 0;
    while (mask < (@as(usize, 1) << @intCast(q))) : (mask += 1) {
        var out: [MAX_PATH]u8 = undefined;
        var olen: usize = 0;
        var bit: usize = 0;
        var k: usize = 0;
        while (k < path.len) {
            if (path[k] == '/') {
                if (olen < MAX_PATH) { out[olen] = '/'; olen += 1; }
                k += 1;
                continue;
            }
            var j = k;
            while (j < path.len and path[j] != '/') : (j += 1) {}
            const opt = path[k] == ':' and path[j - 1] == '?';
            if (opt) {
                if (((mask >> @intCast(bit)) & 1) == 1) {
                    var x = k;
                    while (x < j - 1) : (x += 1) {
                        if (olen < MAX_PATH) { out[olen] = path[x]; olen += 1; }
                    }
                } else if (olen > 0 and out[olen - 1] == '/') {
                    olen -= 1;
                }
                bit += 1;
            } else {
                var x = k;
                while (x < j) : (x += 1) {
                    if (olen < MAX_PATH) { out[olen] = path[x]; olen += 1; }
                }
            }
            k = j;
        }
        if (mask == 0 and olen == 0) { out[0] = '/'; olen = 1; }
        if (parse_and_add(method, out[0..olen], handler, order) != 0) return -1;
    }
    return 0;
}

fn method_matches(rm: u8, m: u8) bool {
    return rm == m or rm == 2;
}

fn prefix_matches(prefix: []const u8, path: []const u8) bool {
    if (prefix.len == 1 and prefix[0] == '/') return true;
    if (path.len == prefix.len and bytes_eq(path.ptr, prefix.ptr, prefix.len)) return true;
    if (path.len > prefix.len and bytes_eq(path.ptr, prefix.ptr, prefix.len) and path[prefix.len] == '/') return true;
    return false;
}

fn match_route(r: *const Route, method: u8, path: []const u8, out: *HandlerOut) bool {
    if (!method_matches(r.method, method)) return false;
    var start: usize = if (path.len > 0 and path[0] == '/') 1 else 0;
    out.param_count = 0;
    var si: usize = 0;
    while (si < r.seg_count) : (si += 1) {
        const s = &r.segs[si];
        if (s.kind == KIND_WILDCARD) return true;
        if (start > path.len) return false;
        var end = start;
        while (end < path.len and path[end] != '/') : (end += 1) {}
        if (s.kind == KIND_STATIC) {
            const slen: usize = s.len;
            if (end - start != slen) return false;
            const roff: usize = s.start;
            if (!bytes_eq(path.ptr + start, r.path[roff..].ptr, slen)) return false;
        } else if (s.kind == KIND_REGEX) {
            if (!regex_ok(s.re, path.ptr + start, end - start)) return false;
        } else {
            if (end == start) return false;
        }
        if (s.kind != KIND_STATIC and out.param_count < MAX_PARAMS) {
            const p = &out.params[out.param_count];
            p.name_ptr = @intCast(@intFromPtr(&r.path) + @as(usize, s.name_start));
            p.name_len = s.name_len;
            p.value_start = @intCast(start);
            p.value_len = @intCast(end - start);
            out.param_count += 1;
        }
        start = if (end < path.len) end + 1 else path.len + 1;
    }
    return start > path.len;
}

fn write_result(out: *[MAX_HANDLERS]HandlerOut, count: u32) i32 {
    result[0] = count;
    var off: usize = 1;
    var i: usize = 0;
    while (i < count) : (i += 1) {
        result[off] = out[i].handler; off += 1;
        result[off] = out[i].param_count; off += 1;
        var j: usize = 0;
        while (j < out[i].param_count) : (j += 1) {
            result[off] = out[i].params[j].name_ptr; off += 1;
            result[off] = out[i].params[j].name_len; off += 1;
            result[off] = out[i].params[j].value_start; off += 1;
            result[off] = out[i].params[j].value_len; off += 1;
        }
    }
    return 1;
}

export fn buffer_ptr() u32 {
    return @intCast(@intFromPtr(&buf));
}

export fn result_ptr() u32 {
    return @intCast(@intFromPtr(&result));
}

export fn add(method: u32, path_len: u32, handler: u32) i32 {
    if (method > 2 or path_len >= MAX_PATH) return -1;
    var path: [MAX_PATH]u8 = undefined;
    var i: usize = 0;
    while (i < path_len) : (i += 1) path[i] = buf[i];
    const order = next_order;
    next_order += 1;
    if (method == 2 and path_len > 0 and path[path_len - 1] == '*') {
        if (mw_count >= MAX_MW) return -1;
        const m = &middlewares[mw_count];
        mw_count += 1;
        m.method = @intCast(method);
        m.handler = handler;
        m.order = order;
        var n: usize = path_len - 1;
        while (n > 0 and path[n - 1] == '/') : (n -= 1) {}
        if (n == 0) { path[0] = '/'; n = 1; }
        m.prefix_len = @intCast(n);
        var k: usize = 0;
        while (k < n) : (k += 1) m.prefix[k] = path[k];
        return 0;
    }
    return if (add_path(@intCast(method), path[0..path_len], handler, order) == 0) 0 else -1;
}

fn hash_bytes(p: [*]const u8, n: usize) u32 {
    var h: u32 = 2166136261;
    var i: usize = 0;
    while (i < n) : (i += 1) {
        h ^= p[i];
        h *%= 16777619;
    }
    return h;
}

export fn finalize() i32 {
    var i: usize = 0;
    while (i < HSIZE) : (i += 1) head[i] = -1;
    hcount = 0;
    i = 0;
    while (i < route_count) : (i += 1) {
        const r = &routes[i];
        const h = hash_bytes(r.path[0..].ptr, r.key_len);
        const b: usize = h & (HSIZE - 1);
        hentries[@intCast(hcount)] = .{ .hash = h, .next = head[b], .route = @intCast(i) };
        head[b] = hcount;
        hcount += 1;
    }
    fast_ready = true;
    return 0;
}

export fn match_path(method: u32, path_len: u32) i32 {
    if (method > 2) return 0;
    const n: usize = path_len;
    var out: [MAX_HANDLERS]HandlerOut = undefined;
    var count: u32 = 0;
    var i: usize = 0;
    while (i < mw_count and count < MAX_HANDLERS) : (i += 1) {
        const m = &middlewares[i];
        if (method_matches(m.method, @intCast(method)) and prefix_matches(m.prefix[0..m.prefix_len], buf[0..n])) {
            out[count].order = m.order;
            out[count].handler = m.handler;
            out[count].param_count = 0;
            count += 1;
        }
    }
    if (fast_ready) {
        var bounds: [MAX_SEGS + 1]usize = undefined;
        var bn: usize = 0;
        var pos: usize = if (n > 0 and buf[0] == '/') 1 else 0;
        while (pos <= n) {
            var end = pos;
            while (end < n and buf[end] != '/') : (end += 1) {}
            if (end > pos and bn < MAX_SEGS) { bounds[bn] = end; bn += 1; }
            if (end >= n) break;
            pos = end + 1;
        }
        var bi: isize = @intCast(bn);
        while (bi > 0 and count < MAX_HANDLERS) {
            bi -= 1;
            const plen = bounds[@intCast(bi)];
            const h = hash_bytes(buf[0..].ptr, plen);
            var e = head[@intCast(h & (HSIZE - 1))];
            while (e >= 0 and count < MAX_HANDLERS) : (e = hentries[@intCast(e)].next) {
                const r = &routes[@intCast(hentries[@intCast(e)].route)];
                if (@as(usize, r.key_len) == plen and bytes_eq(buf[0..].ptr, r.path[0..].ptr, plen)) {
                    var ho: HandlerOut = undefined;
                    ho.order = r.order;
                    ho.handler = r.handler;
                    if (match_route(r, @intCast(method), buf[0..n], &ho)) {
                        out[count] = ho;
                        count += 1;
                    }
                }
            }
        }
        if (n > 0 and buf[0] == '/' and (bn == 0 or bounds[0] != 1) and count < MAX_HANDLERS) {
            const h = hash_bytes(buf[0..].ptr, 1);
            var e = head[@intCast(h & (HSIZE - 1))];
            while (e >= 0 and count < MAX_HANDLERS) : (e = hentries[@intCast(e)].next) {
                const r = &routes[@intCast(hentries[@intCast(e)].route)];
                if (r.key_len == 1 and r.path[0] == '/') {
                    var ho: HandlerOut = undefined;
                    ho.order = r.order;
                    ho.handler = r.handler;
                    if (match_route(r, @intCast(method), buf[0..n], &ho)) {
                        out[count] = ho;
                        count += 1;
                    }
                }
            }
        }
    } else {
        i = 0;
        while (i < route_count and count < MAX_HANDLERS) : (i += 1) {
            var h: HandlerOut = undefined;
            h.order = routes[i].order;
            h.handler = routes[i].handler;
            if (match_route(&routes[i], @intCast(method), buf[0..n], &h)) {
                out[count] = h;
                count += 1;
            }
        }
    }
    if (count == 0) return 0;
    var a: usize = 1;
    while (a < count) : (a += 1) {
        const key = out[a];
        var b: isize = @intCast(a - 1);
        while (b >= 0 and out[@intCast(b)].order > key.order) : (b -= 1) {
            out[@intCast(b + 1)] = out[@intCast(b)];
        }
        out[@intCast(b + 1)] = key;
    }
    return write_result(&out, count);
}

export fn match_id(method: u32, path_len: u32) i32 {
    if (match_path(method, path_len) == 0) return -1;
    return @intCast(result[1]);
}
