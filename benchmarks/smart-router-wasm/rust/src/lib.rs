use std::collections::{HashMap, HashSet};

const BUF_SIZE: usize = 65536;
const RESULT_SIZE: usize = 4096;

static mut BUF: [u8; BUF_SIZE] = [0; BUF_SIZE];
static mut RESULT: [u32; RESULT_SIZE] = [0; RESULT_SIZE];

#[derive(Clone, Copy)]
enum RegexKind {
    Digits,
    Lower,
    Alnum,
}

#[derive(Clone)]
enum Seg {
    Static(Vec<u8>),
    Param(String),
    Regex(String, RegexKind),
    Wildcard,
}

struct Route {
    method: u8,
    pattern: String,
    handler: u32,
    order: u32,
    key_len: usize,
    segs: Vec<Seg>,
}

struct Middleware {
    method: u8,
    prefix: String,
    handler: u32,
    order: u32,
}

struct State {
    routes: Vec<Route>,
    middlewares: Vec<Middleware>,
    table: HashMap<Vec<u8>, Vec<usize>>,
    next_order: u32,
}

static mut STATE: Option<State> = None;

fn parse_method(m: u32) -> Option<u8> {
    match m {
        0 => Some(0),
        1 => Some(1),
        2 => Some(2),
        _ => None,
    }
}

fn parse_regex(re: &str) -> Option<RegexKind> {
    match re {
        "[0-9]+" => Some(RegexKind::Digits),
        "[a-z]+" => Some(RegexKind::Lower),
        "[A-Za-z0-9_-]+" => Some(RegexKind::Alnum),
        _ => None,
    }
}

fn parse_segs(path: &str) -> Option<Vec<Seg>> {
    let mut segs = Vec::new();
    for s in path.split('/').skip(1) {
        if s.is_empty() {
            continue;
        }
        if s == "*" {
            segs.push(Seg::Wildcard);
        } else if let Some(rest) = s.strip_prefix(':') {
            if let Some(open) = rest.find('{') {
                if !rest.ends_with('}') {
                    return None;
                }
                let name = &rest[..open];
                let re = &rest[open + 1..rest.len() - 1];
                segs.push(Seg::Regex(name.to_string(), parse_regex(re)?));
            } else {
                segs.push(Seg::Param(rest.to_string()));
            }
        } else {
            segs.push(Seg::Static(s.as_bytes().to_vec()));
        }
    }
    Some(segs)
}

fn expand_optional(path: &str) -> Vec<String> {
    let mut variants: Vec<Vec<String>> = vec![Vec::new()];
    let mut has_optional = false;
    for seg in path.split('/').skip(1) {
        if seg.is_empty() {
            continue;
        }
        if let Some(rest) = seg.strip_prefix(':') {
            if let Some(name) = rest.strip_suffix('?') {
                has_optional = true;
                let mut next = Vec::with_capacity(variants.len() * 2);
                for v in &variants {
                    next.push(v.clone());
                    let mut with = v.clone();
                    with.push(format!(":{}", name));
                    next.push(with);
                }
                variants = next;
                continue;
            }
        }
        for v in &mut variants {
            v.push(seg.to_string());
        }
    }
    if !has_optional {
        return vec![path.to_string()];
    }
    variants
        .into_iter()
        .map(|v| {
            if v.is_empty() {
                "/".to_string()
            } else {
                format!("/{}", v.join("/"))
            }
        })
        .collect()
}

fn to_matchit(path: &str) -> Option<(String, bool)> {
    let mut out = String::new();
    let mut wildcard = false;
    for s in path.split('/').skip(1) {
        if s.is_empty() {
            continue;
        }
        out.push('/');
        if s == "*" {
            out.push_str("{*rest}");
            wildcard = true;
        } else if let Some(rest) = s.strip_prefix(':') {
            if rest.contains('{') {
                return None;
            }
            out.push('{');
            out.push_str(rest);
            out.push('}');
        } else {
            out.push_str(s);
        }
    }
    if out.is_empty() {
        out.push('/');
    }
    Some((out, wildcard))
}

fn method_matches(route_method: u8, method: u8) -> bool {
    route_method == method || route_method == 2
}

fn regex_ok(kind: RegexKind, bytes: &[u8]) -> bool {
    if bytes.is_empty() {
        return false;
    }
    match kind {
        RegexKind::Digits => bytes.iter().all(|b| b.is_ascii_digit()),
        RegexKind::Lower => bytes.iter().all(|b| b.is_ascii_lowercase()),
        RegexKind::Alnum => bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-'),
    }
}

fn next_seg(path: &[u8], start: usize) -> (usize, usize) {
    let mut end = start;
    while end < path.len() && path[end] != b'/' {
        end += 1;
    }
    (start, end)
}

fn match_fallback(
    route: &Route,
    method: u8,
    path: &[u8],
    params: &mut Vec<(u32, u32, u32, u32)>,
) -> bool {
    if !method_matches(route.method, method) {
        return false;
    }
    let mut start = if !path.is_empty() && path[0] == b'/' { 1 } else { 0 };
    for seg in &route.segs {
        if matches!(seg, Seg::Wildcard) {
            return true;
        }
        if start > path.len() {
            return false;
        }
        let (s, e) = next_seg(path, start);
        match seg {
            Seg::Static(want) => {
                if &path[s..e] != want.as_slice() {
                    return false;
                }
            }
            Seg::Param(name) => {
                if e == s {
                    return false;
                }
                params.push((name.as_ptr() as u32, name.len() as u32, s as u32, (e - s) as u32));
            }
            Seg::Regex(name, kind) => {
                if !regex_ok(*kind, &path[s..e]) {
                    return false;
                }
                params.push((name.as_ptr() as u32, name.len() as u32, s as u32, (e - s) as u32));
            }
            Seg::Wildcard => {
                return true;
            }
        }
        start = if e < path.len() { e + 1 } else { path.len() + 1 };
    }
    start > path.len()
}

fn static_prefix(segs: &[Seg], upto: usize) -> String {
    let mut out = String::new();
    for i in 0..upto {
        if i > 0 {
            out.push('/');
        }
        if let Seg::Static(b) = &segs[i] {
            out.push_str(&String::from_utf8_lossy(b));
        }
    }
    out
}

fn has_conflict(routes: &[Route]) -> bool {
    let mut statics: HashSet<String> = HashSet::new();
    for r in routes {
        let mut first_param = None;
        for (i, seg) in r.segs.iter().enumerate() {
            if !matches!(seg, Seg::Static(_)) {
                first_param = Some(i);
                break;
            }
        }
        if first_param.is_none() {
            for i in 0..=r.segs.len() {
                statics.insert(format!("{}|{}|{}", r.segs.len(), static_prefix(&r.segs, i), i));
            }
        }
    }
    for r in routes {
        for (i, seg) in r.segs.iter().enumerate() {
            if !matches!(seg, Seg::Static(_)) {
                let key = format!("{}|{}|{}", r.segs.len(), static_prefix(&r.segs, i), i);
                if statics.contains(&key) {
                    return true;
                }
                break;
            }
        }
    }
    false
}

struct HandlerOut {
    order: u32,
    handler: u32,
    params: Vec<(u32, u32, u32, u32)>,
}

fn prefix_matches(prefix: &str, path: &str) -> bool {
    if prefix == "/" {
        return true;
    }
    if path == prefix {
        return true;
    }
    path.starts_with(prefix) && path.as_bytes().get(prefix.len()) == Some(&b'/')
}

fn is_middleware(method: u8, pattern: &str) -> Option<String> {
    if method != 2 || !pattern.ends_with('*') {
        return None;
    }
    let base = pattern.trim_end_matches('*').trim_end_matches('/');
    Some(if base.is_empty() { "/".to_string() } else { base.to_string() })
}

fn write_result(handlers: &[HandlerOut]) -> u32 {
    unsafe {
        let r = &mut *std::ptr::addr_of_mut!(RESULT);
        r[0] = handlers.len() as u32;
        let mut i = 1;
        for h in handlers {
            r[i] = h.handler;
            r[i + 1] = h.params.len() as u32;
            i += 2;
            for (np, nl, vs, vl) in &h.params {
                r[i] = *np;
                r[i + 1] = *nl;
                r[i + 2] = *vs;
                r[i + 3] = *vl;
                i += 4;
            }
        }
    }
    1
}

#[no_mangle]
pub extern "C" fn buffer_ptr() -> *mut u8 {
    std::ptr::addr_of_mut!(BUF) as *mut u8
}

#[no_mangle]
pub extern "C" fn result_ptr() -> *mut u32 {
    std::ptr::addr_of_mut!(RESULT) as *mut u32
}

fn compute_key_len(pattern: &str) -> usize {
    let b = pattern.as_bytes();
    let mut start = if b.first() == Some(&b'/') { 1 } else { 0 };
    while start < b.len() {
        let mut end = start;
        while end < b.len() && b[end] != b'/' {
            end += 1;
        }
        if end > start && (b[start] == b':' || b[start] == b'*') {
            return if start > 1 { start - 1 } else { 1 };
        }
        start = end + 1;
    }
    b.len()
}

#[no_mangle]
pub extern "C" fn add(method: u32, path_len: u32, handler: u32) -> i32 {
    let method = match parse_method(method) {
        Some(m) => m,
        None => return -1,
    };
    let ptr = std::ptr::addr_of!(BUF) as *const u8;
    let bytes = unsafe { std::slice::from_raw_parts(ptr, path_len as usize) };
    let path = match std::str::from_utf8(bytes) {
        Ok(p) => p,
        Err(_) => return -2,
    };
    let state = unsafe {
        if (*std::ptr::addr_of!(STATE)).is_none() {
            *std::ptr::addr_of_mut!(STATE) = Some(State {
                routes: Vec::new(),
                middlewares: Vec::new(),
                table: HashMap::new(),
                next_order: 0,
            });
        }
        (*std::ptr::addr_of_mut!(STATE)).as_mut().unwrap()
    };
    let order = state.next_order;
    state.next_order += 1;
    if let Some(prefix) = is_middleware(method, path) {
        state.middlewares.push(Middleware {
            method,
            prefix,
            handler,
            order,
        });
        return 0;
    }
    for variant in expand_optional(path) {
        let segs = match parse_segs(&variant) {
            Some(s) => s,
            None => return -3,
        };
        state.routes.push(Route {
            method,
            pattern: variant.clone(),
            handler,
            order,
            key_len: compute_key_len(&variant),
            segs,
        });
    }
    0
}

#[no_mangle]
pub extern "C" fn finalize() -> i32 {
    let state = unsafe {
        match (*std::ptr::addr_of_mut!(STATE)).as_mut() {
            Some(s) => s,
            None => return -1,
        }
    };
    let mut table: HashMap<Vec<u8>, Vec<usize>> = HashMap::new();
    for (i, r) in state.routes.iter().enumerate() {
        let key = r.pattern.as_bytes()[..r.key_len].to_vec();
        table.entry(key).or_default().push(i);
    }
    state.table = table;
    0
}

#[no_mangle]
pub extern "C" fn match_id(method: u32, path_len: u32) -> i32 {
    let ok = match_path(method, path_len);
    if ok == 0 {
        -1
    } else {
        unsafe { (*std::ptr::addr_of!(RESULT))[1] as i32 }
    }
}

#[no_mangle]
pub extern "C" fn match_path(method: u32, path_len: u32) -> i32 {
    let method = match parse_method(method) {
        Some(m) => m,
        None => return 0,
    };
    let state = unsafe {
        match (*std::ptr::addr_of_mut!(STATE)).as_mut() {
            Some(s) => s,
            None => return 0,
        }
    };
    let ptr = std::ptr::addr_of!(BUF) as *const u8;
    let bytes = unsafe { std::slice::from_raw_parts(ptr, path_len as usize) };
    let path = match std::str::from_utf8(bytes) {
        Ok(p) => p,
        Err(_) => return 0,
    };
    let mut out: Vec<HandlerOut> = Vec::new();
    for mw in &state.middlewares {
        if method_matches(mw.method, method) && prefix_matches(&mw.prefix, path) {
            out.push(HandlerOut {
                order: mw.order,
                handler: mw.handler,
                params: Vec::new(),
            });
        }
    }
    let mut bounds: Vec<usize> = Vec::new();
    let mut pos = if bytes.first() == Some(&b'/') { 1 } else { 0 };
    while pos <= bytes.len() {
        let mut end = pos;
        while end < bytes.len() && bytes[end] != b'/' {
            end += 1;
        }
        if end > pos {
            bounds.push(end);
        }
        if end >= bytes.len() {
            break;
        }
        pos = end + 1;
    }
    for &plen in bounds.iter().rev() {
        if let Some(list) = state.table.get(&bytes[..plen]) {
            for &ri in list {
                let r = &state.routes[ri];
                let mut params: Vec<(u32, u32, u32, u32)> = Vec::new();
                if match_fallback(r, method, &bytes, &mut params) {
                    out.push(HandlerOut {
                        order: r.order,
                        handler: r.handler,
                        params,
                    });
                }
            }
        }
    }
    if bytes.first() == Some(&b'/') && (bounds.is_empty() || bounds[0] != 1) {
        if let Some(list) = state.table.get(&bytes[..1]) {
            for &ri in list {
                let r = &state.routes[ri];
                let mut params: Vec<(u32, u32, u32, u32)> = Vec::new();
                if match_fallback(r, method, &bytes, &mut params) {
                    out.push(HandlerOut {
                        order: r.order,
                        handler: r.handler,
                        params,
                    });
                }
            }
        }
    }
    out.sort_by_key(|h| h.order);
    if out.is_empty() {
        0
    } else {
        write_result(&out);
        1
    }
}
