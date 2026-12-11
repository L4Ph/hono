///|
enum Seg {
  Static(String)
  Param(String)
  Regex(String, Int)
  Wildcard
}

///|
struct Route {
  method : String
  pattern : String
  handler : Int
  order : Int
  key_len : Int
  segs : Array[Seg]
  names : Array[String]
}

///|
struct Middleware {
  method : String
  prefix : String
  handler : Int
  order : Int
}

///|
struct Node {
  statics : Map[String, Node]
  mut param : Node?
  mut get_id : Int
  mut post_id : Int
  mut all_id : Int
  mut get_names : Array[String]
  mut post_names : Array[String]
  mut all_names : Array[String]
  mut wildcard_id : Int
  mut wildcard_names : Array[String]
}

///|
fn Node::new() -> Node {
  {
    statics: Map::new(),
    param: None,
    get_id: -1,
    post_id: -1,
    all_id: -1,
    get_names: [],
    post_names: [],
    all_names: [],
    wildcard_id: -1,
    wildcard_names: [],
  }
}

///|
let routes : Array[Route] = []

///|
struct State {
  mut root : Node
  mut selected : Int
  mut has_regex : Bool
  param_starts : Array[Int]
  param_ends : Array[Int]
  mut param_count : Int
  mut last_path : String
  mut last_names : Array[String]
  middlewares : Array[Middleware]
  mut next_order : Int
  mut result_ids : Array[Int]
  mut endpoint_slot : Int
  mut table : Map[String, Array[Route]]
}

///|
let state : State = {
  root: Node::new(),
  selected: 0,
  has_regex: false,
  param_starts: Array::make(16, 0),
  param_ends: Array::make(16, 0),
  param_count: 0,
  last_path: "",
  last_names: [],
  middlewares: [],
  next_order: 0,
  result_ids: [],
  endpoint_slot: -1,
  table: Map::new(),
}

///|
fn regex_kind(re : String) -> Int {
  if re == "[0-9]+" {
    0
  } else if re == "[a-z]+" {
    1
  } else if re == "[A-Za-z0-9_-]+" {
    2
  } else {
    -1
  }
}

///|
fn parse_segs(pattern : String) -> Array[Seg]? {
  let out : Array[Seg] = []
  let parts = pattern.split("/").to_array()
  for i = 1; i < parts.length(); i = i + 1 {
    let s = parts[i].to_string()
    if s == "" {
      continue
    }
    if s == "*" {
      out.push(Wildcard)
    } else if s.has_prefix(":") {
      let rest = s.substring(start=1)
      match rest.find("{") {
        Some(open) => {
          if not(rest.has_suffix("}")) {
            return None
          }
          let name = rest.substring(start=0, end=open)
          let re = rest.substring(start=open + 1, end=rest.length() - 1)
          let kind = regex_kind(re)
          if kind < 0 {
            return None
          }
          out.push(Regex(name, kind))
        }
        None => out.push(Param(rest))
      }
    } else {
      out.push(Static(s))
    }
  }
  Some(out)
}

///|
fn expand_optional(pattern : String) -> Array[String] {
  let variants : Array[Array[String]] = [[]]
  let mut has = false
  let parts = pattern.split("/").to_array()
  for i = 1; i < parts.length(); i = i + 1 {
    let s = parts[i].to_string()
    if s.length() > 1 && s.has_prefix(":") && s.has_suffix("?") {
      has = true
      let name = s.substring(start=1, end=s.length() - 1)
      let next : Array[Array[String]] = []
      for v in variants {
        next.push(v.copy())
        let w = v.copy()
        w.push(":" + name)
        next.push(w)
      }
      variants.clear()
      for v in next {
        variants.push(v)
      }
    } else {
      for v in variants {
        v.push(s)
      }
    }
  }
  if not(has) {
    return [pattern]
  }
  let out : Array[String] = []
  for v in variants {
    if v.length() == 0 {
      out.push("/")
    } else {
      let mut s = ""
      for seg in v {
        s = s + "/" + seg
      }
      out.push(s)
    }
  }
  out
}

///|
fn param_names(segs : Array[Seg]) -> Array[String] {
  let names : Array[String] = []
  for seg in segs {
    match seg {
      Param(n) => names.push(n)
      Regex(n, _) => names.push(n)
      _ => ()
    }
  }
  names
}

///|
fn compute_key_len(pattern : String) -> Int {
  let len = pattern.length()
  let mut start = if len > 0 && pattern.at(0) == 47 { 1 } else { 0 }
  while start < len {
    let mut end = start
    while end < len && pattern.at(end) != 47 {
      end += 1
    }
    if end > start && (pattern.at(start) == 58 || pattern.at(start) == 42) {
      return if start > 1 { start - 1 } else { 1 }
    }
    start = end + 1
  }
  len
}

///|
pub fn add(method : String, path : String, handler : Int) -> Int {
  let order = state.next_order
  state.next_order = state.next_order + 1
  if method == "ALL" && path.has_suffix("*") {
    let base = path.substring(start=0, end=path.length() - 1)
    let mut prefix = base
    while prefix.length() > 0 && prefix.at(prefix.length() - 1) == 47 {
      prefix = prefix.substring(start=0, end=prefix.length() - 1)
    }
    if prefix == "" {
      prefix = "/"
    }
    state.middlewares.push({ method: method, prefix: prefix, handler: handler, order: order })
    return 0
  }
  for variant in expand_optional(path) {
    match parse_segs(variant) {
      Some(segs) => {
        for seg in segs {
          match seg {
            Regex(_, _) => state.has_regex = true
            _ => ()
          }
        }
        routes.push({
          method: method,
          pattern: variant,
          handler: handler,
          order: order,
          key_len: compute_key_len(variant),
          segs: segs,
          names: param_names(segs),
        })
      }
      None => return -1
    }
  }
  0
}

///|
fn add_to_node(node : Node, route : Route) -> Unit {
  let mut cur = node
  let mut wildcard = false
  for seg in route.segs {
    match seg {
      Static(s) => {
        match cur.statics.get(s) {
          Some(child) => cur = child
          None => {
            let child = Node::new()
            cur.statics.set(s, child)
            cur = child
          }
        }
      }
      Param(_) => {
        match cur.param {
          Some(child) => cur = child
          None => {
            let child = Node::new()
            cur.param = Some(child)
            cur = child
          }
        }
      }
      Wildcard => {
        cur.wildcard_id = route.handler
        cur.wildcard_names = route.names
        wildcard = true
      }
      Regex(_, _) => ()
    }
    if wildcard {
      break
    }
  }
  if not(wildcard) {
    if route.method == "GET" {
      cur.get_id = route.handler
      cur.get_names = route.names
    } else if route.method == "POST" {
      cur.post_id = route.handler
      cur.post_names = route.names
    } else {
      cur.all_id = route.handler
      cur.all_names = route.names
    }
  }
}

///|
fn seg_is_static(seg : Seg) -> Bool {
  match seg {
    Static(_) => true
    _ => false
  }
}

///|
fn static_prefix(segs : Array[Seg], upto : Int) -> String {
  let mut s = ""
  for i = 0; i < upto; i = i + 1 {
    if i > 0 {
      s = s + "/"
    }
    match segs[i] {
      Static(v) => s = s + v
      _ => ()
    }
  }
  s
}

///|
fn has_conflict(routes : Array[Route]) -> Bool {
  let statics : Map[String, Bool] = Map::new()
  for route in routes {
    let mut first = -1
    for i = 0; i < route.segs.length(); i = i + 1 {
      if not(seg_is_static(route.segs[i])) {
        first = i
        break
      }
    }
    if first == -1 {
      for i = 0; i <= route.segs.length(); i = i + 1 {
        let key = route.segs.length().to_string() + "|" + static_prefix(route.segs, i) + "|" + i.to_string()
        statics.set(key, true)
      }
    }
  }
  for route in routes {
    for i = 0; i < route.segs.length(); i = i + 1 {
      if not(seg_is_static(route.segs[i])) {
        let key = route.segs.length().to_string() + "|" + static_prefix(route.segs, i) + "|" + i.to_string()
        if statics.contains(key) {
          return true
        }
        break
      }
    }
  }
  false
}

///|
pub fn finalize() -> Int {
  let table : Map[String, Array[Route]] = Map::new()
  for route in routes {
    let key = route.pattern.substring(start=0, end=route.key_len)
    match table.get(key) {
      Some(list) => list.push(route)
      None => table.set(key, [route])
    }
  }
  state.table = table
  state.selected = 1
  0
}

///|
fn terminal_id(node : Node, method : String) -> (Int, Array[String]) {
  if method == "GET" && node.get_id != -1 {
    (node.get_id, node.get_names)
  } else if method == "POST" && node.post_id != -1 {
    (node.post_id, node.post_names)
  } else if node.all_id != -1 {
    (node.all_id, node.all_names)
  } else {
    (-1, [])
  }
}

///|
fn seg_eq(path : String, start : Int, end : Int, s : String) -> Bool {
  let n = end - start
  if n != s.length() {
    return false
  }
  let mut i = 0
  while i < n {
    if path.at(start + i) != s.at(i) {
      return false
    }
    i += 1
  }
  true
}

///|
fn match_static_child(path : String, start : Int, len : Int, s : String) -> Int {
  let n = s.length()
  if start + n > len {
    return -1
  }
  let mut i = 0
  while i < n {
    if path.at(start + i) != s.at(i) {
      return -1
    }
    i += 1
  }
  if start + n == len {
    return len
  }
  if path.at(start + n) == 47 {
    return start + n
  }
  -1
}

///|
fn match_fast(node : Node, method : String, path : String, start : Int, len : Int) -> Int {
  if start > len {
    let (id, names) = terminal_id(node, method)
    if id != -1 {
      state.last_names = names
      return id
    }
    if node.wildcard_id != -1 {
      state.last_names = node.wildcard_names
      return node.wildcard_id
    }
    return -1
  }
  let mut end = start
  while end < len && path.at(end) != 47 {
    end += 1
  }
  let view = path.exact_view(start=start, end=end)
  match node.statics.get_from_string(view) {
    Some(child) => {
      let next = if end < len { end + 1 } else { len + 1 }
      let saved = state.param_count
      let id = match_fast(child, method, path, next, len)
      if id != -1 {
        return id
      }
      state.param_count = saved
    }
    None => ()
  }
  if end > start {
    match node.param {
      Some(child) => {
        let added = state.param_count < 16
        if added {
          state.param_starts[state.param_count] = start
          state.param_ends[state.param_count] = end
          state.param_count = state.param_count + 1
        }
        let next = if end < len { end + 1 } else { len + 1 }
        let id = match_fast(child, method, path, next, len)
        if id != -1 {
          return id
        }
        if added {
          state.param_count = state.param_count - 1
        }
      }
      None => ()
    }
  }
  if node.wildcard_id != -1 {
    state.last_names = node.wildcard_names
    return node.wildcard_id
  }
  -1
}

///|
fn regex_ok(kind : Int, path : String, start : Int, end : Int) -> Bool {
  if end <= start {
    return false
  }
  let mut i = start
  while i < end {
    let c = path.at(i)
    if kind == 0 {
      if c < 48 || c > 57 {
        return false
      }
    } else if kind == 1 {
      if c < 97 || c > 122 {
        return false
      }
    } else {
      if not(
        (c >= 97 && c <= 122) ||
        (c >= 65 && c <= 90) ||
        (c >= 48 && c <= 57) ||
        c == 95 ||
        c == 45
      ) {
        return false
      }
    }
    i += 1
  }
  true
}

///|
fn match_fallback(route : Route, method : String, path : String, start : Int, len : Int) -> Bool {
  if not(route.method == method || route.method == "ALL") {
    return false
  }
  state.param_count = 0
  let mut pos = start
  for seg in route.segs {
    match seg {
      Wildcard => return true
      Static(s) => {
        if pos > len {
          return false
        }
        let end = match_static_child(path, pos, len, s)
        if end == -1 {
          return false
        }
        pos = if end < len { end + 1 } else { len + 1 }
      }
      Param(_) => {
        if pos > len {
          return false
        }
        let mut end = pos
        while end < len && path.at(end) != 47 {
          end += 1
        }
        if end == pos {
          return false
        }
        if state.param_count < 16 {
          state.param_starts[state.param_count] = pos
          state.param_ends[state.param_count] = end
          state.param_count = state.param_count + 1
        }
        pos = if end < len { end + 1 } else { len + 1 }
      }
      Regex(_, kind) => {
        if pos > len {
          return false
        }
        let mut end = pos
        while end < len && path.at(end) != 47 {
          end += 1
        }
        if not(regex_ok(kind, path, pos, end)) {
          return false
        }
        if state.param_count < 16 {
          state.param_starts[state.param_count] = pos
          state.param_ends[state.param_count] = end
          state.param_count = state.param_count + 1
        }
        pos = if end < len { end + 1 } else { len + 1 }
      }
    }
  }
  pos > len
}

///|
fn prefix_matches(prefix : String, path : String) -> Bool {
  if prefix == "/" {
    return true
  }
  if path == prefix {
    return true
  }
  path.length() > prefix.length() &&
    path.has_prefix(prefix) &&
    path.at(prefix.length()) == 47
}

///|
pub fn route_match(method : String, path : String) -> Int {
  state.last_path = path
  state.last_names = []
  state.param_count = 0
  state.result_ids = []
  state.endpoint_slot = -1
  let len = path.length()
  let start = if len > 0 && path.at(0) == 47 { 1 } else { 0 }
  for mw in state.middlewares {
    if (mw.method == method || mw.method == "ALL") && prefix_matches(mw.prefix, path) {
      state.result_ids.push(mw.handler)
    }
  }
  let bounds : Array[Int] = []
  let mut pos = if len > 0 && path.at(0) == 47 { 1 } else { 0 }
  while pos <= len {
    let mut end = pos
    while end < len && path.at(end) != 47 {
      end += 1
    }
    if end > pos {
      bounds.push(end)
    }
    if end >= len {
      break
    }
    pos = end + 1
  }
  for bi = bounds.length() - 1; bi >= 0; bi = bi - 1 {
    let plen = bounds[bi]
    let view = path.exact_view(start=0, end=plen)
    match state.table.get_from_string(view) {
      Some(list) => {
        for route in list {
          let saved_count = state.param_count
          let saved_names = state.last_names
          if match_fallback(route, method, path, start, len) {
            state.last_names = route.names
            state.endpoint_slot = state.result_ids.length()
            state.result_ids.push(route.handler)
          } else {
            state.param_count = saved_count
            state.last_names = saved_names
          }
        }
      }
      None => ()
    }
  }
  if len > 0 && path.at(0) == 47 && (bounds.length() == 0 || bounds[0] != 1) {
    let view = path.exact_view(start=0, end=1)
    match state.table.get_from_string(view) {
      Some(list) => {
        for route in list {
          let saved_count = state.param_count
          let saved_names = state.last_names
          if match_fallback(route, method, path, start, len) {
            state.last_names = route.names
            state.endpoint_slot = state.result_ids.length()
            state.result_ids.push(route.handler)
          } else {
            state.param_count = saved_count
            state.last_names = saved_names
          }
        }
      }
      None => ()
    }
  }
  if state.result_ids.length() > 0 {
    state.result_ids[0]
  } else {
    -1
  }
}

///|
pub fn handler_count() -> Int {
  state.result_ids.length()
}

///|
pub fn handler_id(h : Int) -> Int {
  if h >= 0 && h < state.result_ids.length() {
    state.result_ids[h]
  } else {
    -1
  }
}

///|
pub fn handler_param_count(h : Int) -> Int {
  if h == state.endpoint_slot {
    state.param_count
  } else {
    0
  }
}

///|
pub fn handler_param_name(h : Int, i : Int) -> String {
  if h == state.endpoint_slot && i >= 0 && i < state.last_names.length() {
    state.last_names[i]
  } else {
    ""
  }
}

///|
pub fn handler_param_value(h : Int, i : Int) -> String {
  if h == state.endpoint_slot && i >= 0 && i < state.param_count {
    state.last_path.substring(start=state.param_starts[i], end=state.param_ends[i])
  } else {
    ""
  }
}

///|
pub fn param_count() -> Int {
  handler_param_count(0)
}

///|
pub fn param_name(i : Int) -> String {
  handler_param_name(0, i)
}

///|
pub fn param_value(i : Int) -> String {
  handler_param_value(0, i)
}
