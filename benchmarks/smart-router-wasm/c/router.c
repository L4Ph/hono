#include <stdint.h>

#define MAX_ROUTES 12000
#define MAX_SEGS 12
#define MAX_PATH 128
#define MAX_MW 128
#define MAX_HANDLERS 8
#define MAX_PARAMS 16

#define KIND_STATIC 0
#define KIND_PARAM 1
#define KIND_REGEX 2
#define KIND_WILDCARD 3

typedef struct {
  uint8_t kind;
  uint8_t re;
  uint16_t start;
  uint16_t len;
  uint16_t name_start;
  uint16_t name_len;
} Seg;

typedef struct {
  uint8_t method;
  uint32_t handler;
  uint32_t order;
  uint16_t path_len;
  uint16_t key_len;
  uint16_t seg_count;
  char path[MAX_PATH];
  Seg segs[MAX_SEGS];
} Route;

typedef struct {
  uint8_t method;
  uint32_t handler;
  uint32_t order;
  uint16_t prefix_len;
  char prefix[MAX_PATH];
} Middleware;

typedef struct {
  uint32_t name_ptr;
  uint32_t name_len;
  uint32_t value_start;
  uint32_t value_len;
} Param;

typedef struct {
  uint32_t order;
  uint32_t handler;
  uint32_t param_count;
  Param params[MAX_PARAMS];
} HandlerOut;

#define HSIZE 65536
typedef struct {
  uint32_t hash;
  int32_t next;
  int32_t route;
} HEntry;

static uint8_t buf[65536];
static uint32_t result[4096];
static Route routes[MAX_ROUTES];
static Middleware middlewares[MAX_MW];
static uint32_t route_count = 0;
static uint32_t mw_count = 0;
static uint32_t next_order = 0;
static int32_t head[HSIZE];
static HEntry hentries[MAX_ROUTES];
static int32_t hcount = 0;
static int fast_ready = 0;

void *memcpy(void *dst, const void *src, unsigned long n) {
  uint8_t *d = (uint8_t *)dst;
  const uint8_t *s = (const uint8_t *)src;
  for (unsigned long i = 0; i < n; i++) d[i] = s[i];
  return dst;
}

void *memset(void *dst, int c, unsigned long n) {
  uint8_t *d = (uint8_t *)dst;
  for (unsigned long i = 0; i < n; i++) d[i] = (uint8_t)c;
  return dst;
}

static int bytes_eq(const uint8_t *a, const char *b, uint32_t n) {
  for (uint32_t i = 0; i < n; i++) if (a[i] != (uint8_t)b[i]) return 0;
  return 1;
}

static int bytes_eq_n(const uint8_t *a, const uint8_t *b, uint32_t n) {
  for (uint32_t i = 0; i < n; i++) if (a[i] != b[i]) return 0;
  return 1;
}

static int regex_ok(uint8_t kind, const uint8_t *p, uint32_t n) {
  if (n == 0) return 0;
  for (uint32_t i = 0; i < n; i++) {
    uint8_t c = p[i];
    if (kind == 0) { if (c < '0' || c > '9') return 0; }
    else if (kind == 1) { if (c < 'a' || c > 'z') return 0; }
    else {
      if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-')) return 0;
    }
  }
  return 1;
}

static int parse_regex(const uint8_t *p, uint32_t n) {
  if (n == 6 && p[0] == '[' && p[1] == '0' && p[2] == '-' && p[3] == '9' && p[4] == ']' && p[5] == '+') return 0;
  if (n == 6 && p[0] == '[' && p[1] == 'a' && p[2] == '-' && p[3] == 'z' && p[4] == ']' && p[5] == '+') return 1;
  if (n == 14 && p[0] == '[' && p[1] == 'A' && p[2] == '-' && p[3] == 'Z' && p[4] == 'a' && p[5] == '-' && p[6] == 'z' && p[7] == '0' && p[8] == '-' && p[9] == '9' && p[10] == '_' && p[11] == '-' && p[12] == ']' && p[13] == '+') return 2;
  return -1;
}

static int parse_and_add(uint8_t method, const char *path, uint32_t plen, uint32_t handler, uint32_t order) {
  if (route_count >= MAX_ROUTES || plen >= MAX_PATH) return -1;
  Route *r = &routes[route_count];
  r->method = method;
  r->handler = handler;
  r->order = order;
  r->path_len = (uint16_t)plen;
  for (uint32_t i = 0; i < plen; i++) r->path[i] = path[i];
  r->path[plen] = 0;
  r->seg_count = 0;
  r->key_len = (uint16_t)plen;
  int key_set = 0;
  uint32_t start = 0;
  if (plen > 0 && path[0] == '/') start = 1;
  while (start < plen) {
    uint32_t end = start;
    while (end < plen && path[end] != '/') end++;
    if (end > start) {
      if (r->seg_count >= MAX_SEGS) return -1;
      Seg *s = &r->segs[r->seg_count++];
      s->start = (uint16_t)start;
      s->len = (uint16_t)(end - start);
      s->name_start = 0;
      s->name_len = 0;
      if (end - start == 1 && path[start] == '*') {
        s->kind = KIND_WILDCARD;
      } else if (path[start] == ':') {
        uint32_t open = start + 1;
        while (open < end && path[open] != '{') open++;
        s->name_start = (uint16_t)(start + 1);
        s->name_len = (uint16_t)(open - (start + 1));
        if (open < end) {
          if (path[end - 1] != '}') return -1;
          int re = parse_regex((const uint8_t *)path + open + 1, end - open - 2);
          if (re < 0) return -1;
          s->kind = KIND_REGEX;
          s->re = (uint8_t)re;
        } else {
          s->kind = KIND_PARAM;
        }
      } else {
        s->kind = KIND_STATIC;
      }
      if (!key_set && s->kind != KIND_STATIC) {
        r->key_len = (uint16_t)(start > 1 ? start - 1 : 1);
        key_set = 1;
      }
    }
    start = end + 1;
  }
  route_count++;
  return 0;
}

static int add_variants(uint8_t method, const char *path, uint32_t plen, uint32_t handler, uint32_t order) {
  // count optional segments
  uint32_t q = 0;
  for (uint32_t i = 0; i < plen; i++) {
    if (path[i] == ':' && (i == 0 || path[i - 1] == '/')) {
      uint32_t j = i;
      while (j < plen && path[j] != '/') j++;
      if (j > i && path[j - 1] == '?') q++;
    }
  }
  if (q == 0) return parse_and_add(method, path, plen, handler, order);
  if (q > 4) return -1;
  for (uint32_t mask = 0; mask < (1u << q); mask++) {
    char out[MAX_PATH];
    uint32_t olen = 0;
    uint32_t bit = 0;
    uint32_t i = 0;
    while (i < plen) {
      if (path[i] == '/' ) { if (olen < MAX_PATH) out[olen++] = '/'; i++; continue; }
      uint32_t j = i;
      while (j < plen && path[j] != '/') j++;
      int opt = (path[i] == ':' && path[j - 1] == '?');
      if (opt) {
        if ((mask >> bit) & 1) {
          for (uint32_t k = i; k < j - 1; k++) if (olen < MAX_PATH) out[olen++] = path[k];
        } else if (olen > 0 && out[olen - 1] == '/') {
          olen--;
        }
        bit++;
      } else {
        for (uint32_t k = i; k < j; k++) if (olen < MAX_PATH) out[olen++] = path[k];
      }
      i = j;
    }
    if (mask == 0 && olen == 0) { out[olen++] = '/'; }
    if (parse_and_add(method, out, olen, handler, order) != 0) return -1;
  }
  return 0;
}

static int method_matches(uint8_t route_method, uint8_t method) {
  return route_method == method || route_method == 2;
}

static int prefix_matches(const char *prefix, uint32_t plen, const uint8_t *path, uint32_t len) {
  if (plen == 1 && prefix[0] == '/') return 1;
  if (len == plen && bytes_eq(path, prefix, plen)) return 1;
  if (len > plen && bytes_eq(path, prefix, plen) && path[plen] == '/') return 1;
  return 0;
}

static int match_route(const Route *r, uint8_t method, const uint8_t *path, uint32_t len, HandlerOut *out) {
  if (!method_matches(r->method, method)) return 0;
  uint32_t start = (len > 0 && path[0] == '/') ? 1 : 0;
  out->param_count = 0;
  for (uint32_t si = 0; si < r->seg_count; si++) {
    const Seg *s = &r->segs[si];
    if (s->kind == KIND_WILDCARD) return 1;
    if (start > len) return 0;
    uint32_t end = start;
    while (end < len && path[end] != '/') end++;
    if (s->kind == KIND_STATIC) {
      if (end - start != s->len || !bytes_eq_n(path + start, (const uint8_t *)r->path + s->start, s->len)) return 0;
    } else if (s->kind == KIND_PARAM) {
      if (end == start) return 0;
    } else {
      if (!regex_ok(s->re, path + start, end - start)) return 0;
    }
    if (s->kind != KIND_STATIC && out->param_count < MAX_PARAMS) {
      Param *p = &out->params[out->param_count++];
      p->name_ptr = (uint32_t)(uintptr_t)(r->path + s->name_start);
      p->name_len = s->name_len;
      p->value_start = start;
      p->value_len = end - start;
    }
    start = (end < len) ? end + 1 : len + 1;
  }
  return start > len;
}

static uint32_t write_result(HandlerOut *out, uint32_t count) {
  result[0] = count;
  uint32_t off = 1;
  for (uint32_t i = 0; i < count; i++) {
    result[off++] = out[i].handler;
    result[off++] = out[i].param_count;
    for (uint32_t j = 0; j < out[i].param_count; j++) {
      result[off++] = out[i].params[j].name_ptr;
      result[off++] = out[i].params[j].name_len;
      result[off++] = out[i].params[j].value_start;
      result[off++] = out[i].params[j].value_len;
    }
  }
  return 1;
}

__attribute__((export_name("buffer_ptr"))) uint32_t buffer_ptr(void) { return (uint32_t)(uintptr_t)buf; }
__attribute__((export_name("result_ptr"))) uint32_t result_ptr(void) { return (uint32_t)(uintptr_t)result; }

__attribute__((export_name("add"))) int32_t add(uint32_t method, uint32_t path_len, uint32_t handler) {
  if (method > 2 || path_len >= MAX_PATH) return -1;
  char path[MAX_PATH];
  for (uint32_t i = 0; i < path_len; i++) path[i] = (char)buf[i];
  path[path_len] = 0;
  uint32_t order = next_order++;
  if (method == 2 && path_len > 0 && path[path_len - 1] == '*') {
    if (mw_count >= MAX_MW) return -1;
    Middleware *m = &middlewares[mw_count++];
    m->method = (uint8_t)method;
    m->handler = handler;
    m->order = order;
    uint32_t n = path_len - 1;
    while (n > 0 && path[n - 1] == '/') n--;
    if (n == 0) { path[0] = '/'; n = 1; }
    m->prefix_len = (uint16_t)n;
    for (uint32_t i = 0; i < n; i++) m->prefix[i] = path[i];
    return 0;
  }
  return add_variants((uint8_t)method, path, path_len, handler, order) == 0 ? 0 : -1;
}

static uint32_t hash_bytes(const uint8_t *p, uint32_t n) {
  uint32_t h = 2166136261u;
  for (uint32_t i = 0; i < n; i++) {
    h ^= p[i];
    h *= 16777619u;
  }
  return h;
}

__attribute__((export_name("finalize"))) int32_t finalize(void) {
  for (uint32_t i = 0; i < HSIZE; i++) head[i] = -1;
  hcount = 0;
  for (uint32_t i = 0; i < route_count; i++) {
    const Route *r = &routes[i];
    uint32_t h = hash_bytes((const uint8_t *)r->path, r->key_len);
    uint32_t b = h & (HSIZE - 1);
    HEntry *e = &hentries[hcount];
    e->hash = h;
    e->next = head[b];
    e->route = (int32_t)i;
    head[b] = hcount;
    hcount++;
  }
  fast_ready = 1;
  return 0;
}

__attribute__((export_name("match_path"))) int32_t match_path(uint32_t method, uint32_t path_len) {
  if (method > 2) return 0;
  HandlerOut out[MAX_HANDLERS];
  uint32_t count = 0;
  for (uint32_t i = 0; i < mw_count && count < MAX_HANDLERS; i++) {
    if (method_matches(middlewares[i].method, (uint8_t)method) &&
        prefix_matches(middlewares[i].prefix, middlewares[i].prefix_len, buf, path_len)) {
      out[count].order = middlewares[i].order;
      out[count].handler = middlewares[i].handler;
      out[count].param_count = 0;
      count++;
    }
  }
  if (fast_ready) {
    uint32_t bounds[MAX_SEGS + 1];
    uint32_t bn = 0;
    uint32_t pos = (path_len > 0 && buf[0] == '/') ? 1 : 0;
    while (pos <= path_len) {
      uint32_t end = pos;
      while (end < path_len && buf[end] != '/') end++;
      if (end > pos && bn < MAX_SEGS) bounds[bn++] = end;
      if (end >= path_len) break;
      pos = end + 1;
    }
    for (int32_t bi = (int32_t)bn - 1; bi >= 0 && count < MAX_HANDLERS; bi--) {
      uint32_t plen = bounds[bi];
      uint32_t h = hash_bytes(buf, plen);
      int32_t e = head[h & (HSIZE - 1)];
      while (e >= 0 && count < MAX_HANDLERS) {
        const Route *r = &routes[hentries[e].route];
        if (r->key_len == plen && bytes_eq_n(buf, (const uint8_t *)r->path, plen)) {
          HandlerOut ho;
          ho.order = r->order;
          ho.handler = r->handler;
          if (match_route(r, (uint8_t)method, buf, path_len, &ho)) out[count++] = ho;
        }
        e = hentries[e].next;
      }
    }
    if (path_len > 0 && buf[0] == '/' && (bn == 0 || bounds[0] != 1) && count < MAX_HANDLERS) {
      uint32_t h = hash_bytes(buf, 1);
      int32_t e = head[h & (HSIZE - 1)];
      while (e >= 0 && count < MAX_HANDLERS) {
        const Route *r = &routes[hentries[e].route];
        if (r->key_len == 1 && r->path[0] == '/') {
          HandlerOut ho;
          ho.order = r->order;
          ho.handler = r->handler;
          if (match_route(r, (uint8_t)method, buf, path_len, &ho)) out[count++] = ho;
        }
        e = hentries[e].next;
      }
    }
  } else {
    for (uint32_t i = 0; i < route_count && count < MAX_HANDLERS; i++) {
      HandlerOut h;
      h.order = routes[i].order;
      h.handler = routes[i].handler;
      if (match_route(&routes[i], (uint8_t)method, buf, path_len, &h)) {
        out[count++] = h;
      }
    }
  }
  if (count == 0) return 0;
  // insertion sort by order
  for (uint32_t i = 1; i < count; i++) {
    HandlerOut key = out[i];
    int32_t j = (int32_t)i - 1;
    while (j >= 0 && out[j].order > key.order) { out[j + 1] = out[j]; j--; }
    out[j + 1] = key;
  }
  write_result(out, count);
  return 1;
}

__attribute__((export_name("match_id"))) int32_t match_id(uint32_t method, uint32_t path_len) {
  if (!match_path(method, path_len)) return -1;
  return (int32_t)result[1];
}
