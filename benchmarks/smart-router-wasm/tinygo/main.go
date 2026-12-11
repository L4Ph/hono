package main

import "unsafe"

const bufSize = 65536
const resultSize = 4096

var buf [bufSize]byte
var result [resultSize]uint32

type RegexKind uint8

const (
	ReDigits RegexKind = iota
	ReLower
	ReAlnum
)

type SegKind uint8

const (
	SegStatic SegKind = iota
	SegParam
	SegRegex
	SegWildcard
)

type Seg struct {
	kind  SegKind
	name  string
	value string
	re    RegexKind
}

type Route struct {
	method  uint8
	pattern string
	handler uint32
	order   uint32
	keyLen  int
	segs    []Seg
	names   []string
}

type Middleware struct {
	method  uint8
	prefix  string
	handler uint32
	order   uint32
}

type Terminal struct {
	method     uint8
	handler    uint32
	order      uint32
	paramNames []string
}

var middlewares []Middleware
var nextOrder uint32

const MAX_ROUTES = 12000
const HSIZE = 65536

var head [HSIZE]int32
var eh [MAX_ROUTES]uint32
var enext [MAX_ROUTES]int32
var fastReady bool

var gOrders [8]uint32
var gIds [8]uint32
var gNames [8][]string
var gPcs [8]int
var gPbuf [8][16]Param
var gHc int

func hashBytes(p []byte) uint32 {
	var h uint32 = 2166136261
	for _, c := range p {
		h ^= uint32(c)
		h *= 16777619
	}
	return h
}

func computeKeyLen(pattern string) int {
	start := 0
	if len(pattern) > 0 && pattern[0] == '/' {
		start = 1
	}
	for start < len(pattern) {
		end := start
		for end < len(pattern) && pattern[end] != '/' {
			end++
		}
		if end > start && (pattern[start] == ':' || pattern[start] == '*') {
			if start > 1 {
				return start - 1
			}
			return 1
		}
		start = end + 1
	}
	return len(pattern)
}

type Node struct {
	statics   map[string]int
	param     int
	terminals []Terminal
	wildcards []Terminal
	children  []*Node
}

type Fast struct {
	root *Node
}

var routes []Route
var fast *Fast
var selected uint8

func newNode() *Node {
	return &Node{statics: map[string]int{}, param: -1}
}

func parseMethod(m uint32) (uint8, bool) {
	switch m {
	case 0:
		return 0, true
	case 1:
		return 1, true
	case 2:
		return 2, true
	}
	return 0, false
}

func parseRegex(re string) (RegexKind, bool) {
	switch re {
	case "[0-9]+":
		return ReDigits, true
	case "[a-z]+":
		return ReLower, true
	case "[A-Za-z0-9_-]+":
		return ReAlnum, true
	}
	return 0, false
}

func parseSegs(pattern string) ([]Seg, bool) {
	segs := []Seg{}
	start := 0
	for i := 0; i <= len(pattern); i++ {
		if i == len(pattern) || pattern[i] == '/' {
			if i > start {
				s := pattern[start:i]
				if s == "*" {
					segs = append(segs, Seg{kind: SegWildcard})
				} else if len(s) > 0 && s[0] == ':' {
					rest := s[1:]
					if open := indexByte(rest, '{'); open >= 0 {
						if rest[len(rest)-1] != '}' {
							return nil, false
						}
						name := rest[:open]
						re := rest[open+1 : len(rest)-1]
						kind, ok := parseRegex(re)
						if !ok {
							return nil, false
						}
						segs = append(segs, Seg{kind: SegRegex, name: name, re: kind})
					} else {
						segs = append(segs, Seg{kind: SegParam, name: rest})
					}
				} else {
					segs = append(segs, Seg{kind: SegStatic, value: s})
				}
			}
			start = i + 1
		}
	}
	return segs, true
}

func indexByte(s string, b byte) int {
	for i := 0; i < len(s); i++ {
		if s[i] == b {
			return i
		}
	}
	return -1
}

func expandOptional(pattern string) ([]string, bool) {
	variants := [][]string{{}}
	hasOptional := false
	start := 0
	for i := 0; i <= len(pattern); i++ {
		if i == len(pattern) || pattern[i] == '/' {
			if i > start {
				seg := pattern[start:i]
				if len(seg) > 1 && seg[0] == ':' && seg[len(seg)-1] == '?' {
					hasOptional = true
					name := seg[1 : len(seg)-1]
					next := make([][]string, 0, len(variants)*2)
					for _, v := range variants {
						next = append(next, append([]string{}, v...))
						with := append([]string{}, v...)
						with = append(with, ":"+name)
						next = append(next, with)
					}
					variants = next
				} else {
					for j := range variants {
						variants[j] = append(variants[j], seg)
					}
				}
			}
			start = i + 1
		}
	}
	if !hasOptional {
		return []string{pattern}, true
	}
	out := make([]string, 0, len(variants))
	for _, v := range variants {
		if len(v) == 0 {
			out = append(out, "/")
		} else {
			s := ""
			for _, seg := range v {
				s += "/" + seg
			}
			out = append(out, s)
		}
	}
	return out, true
}

func hasRegex(segs []Seg) bool {
	for _, s := range segs {
		if s.kind == SegRegex {
			return true
		}
	}
	return false
}

func paramNames(segs []Seg) []string {
	out := []string{}
	for _, s := range segs {
		if s.kind == SegParam || s.kind == SegRegex {
			out = append(out, s.name)
		}
	}
	return out
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}

func staticPrefix(segs []Seg, upto int) string {
	s := ""
	for i := 0; i < upto; i++ {
		if i > 0 {
			s += "/"
		}
		if segs[i].kind == SegStatic {
			s += segs[i].value
		}
	}
	return s
}

func hasConflict(routes []Route) bool {
	statics := map[string]bool{}
	for _, r := range routes {
		first := -1
		for i, seg := range r.segs {
			if seg.kind != SegStatic {
				first = i
				break
			}
		}
		if first == -1 {
			for i := 0; i <= len(r.segs); i++ {
				statics[itoa(len(r.segs))+"|"+staticPrefix(r.segs, i)+"|"+itoa(i)] = true
			}
		}
	}
	for _, r := range routes {
		for i, seg := range r.segs {
			if seg.kind != SegStatic {
				key := itoa(len(r.segs)) + "|" + staticPrefix(r.segs, i) + "|" + itoa(i)
				if statics[key] {
					return true
				}
				break
			}
		}
	}
	return false
}

func buildFast() (*Fast, bool) {
	root := newNode()
	for _, r := range routes {
		if hasRegex(r.segs) {
			return nil, false
		}
		node := root
		wildcard := false
		for _, seg := range r.segs {
			switch seg.kind {
			case SegStatic:
				idx, ok := node.statics[seg.value]
				if !ok {
					child := newNode()
					node.children = append(node.children, child)
					idx = len(node.children) - 1
					node.statics[seg.value] = idx
				}
				node = node.children[idx]
			case SegParam:
				if node.param < 0 {
					child := newNode()
					node.children = append(node.children, child)
					node.param = len(node.children) - 1
				}
				node = node.children[node.param]
			case SegWildcard:
				node.wildcards = append(node.wildcards, Terminal{method: r.method, handler: r.handler, order: r.order, paramNames: r.names})
				wildcard = true
			}
			if wildcard {
				break
			}
		}
		if !wildcard {
			node.terminals = append(node.terminals, Terminal{method: r.method, handler: r.handler, order: r.order, paramNames: r.names})
		}
	}
	return &Fast{root: root}, true
}

func terminal(n *Node, method uint8) (Terminal, bool) {
	for _, t := range n.terminals {
		if t.method == method {
			return t, true
		}
	}
	for _, t := range n.terminals {
		if t.method == 2 {
			return t, true
		}
	}
	return Terminal{}, false
}

func wildcard(n *Node, method uint8) (Terminal, bool) {
	for _, t := range n.wildcards {
		if t.method == method {
			return t, true
		}
	}
	for _, t := range n.wildcards {
		if t.method == 2 {
			return t, true
		}
	}
	return Terminal{}, false
}

type Param struct {
	start uint32
	len   uint32
}

func nextSeg(path []byte, start int) (int, int) {
	end := start
	for end < len(path) && path[end] != '/' {
		end++
	}
	return start, end
}

func nextStart(end, n int) int {
	if end < n {
		return end + 1
	}
	return n + 1
}

func slashStart(path []byte) int {
	if len(path) > 0 && path[0] == '/' {
		return 1
	}
	return 0
}

func bytesEqualString(b []byte, s string) bool {
	if len(b) != len(s) {
		return false
	}
	for i := 0; i < len(b); i++ {
		if b[i] != s[i] {
			return false
		}
	}
	return true
}

func matchFast(n *Node, method uint8, path []byte, start int, params *[16]Param, count *int) (uint32, uint32, []string, bool) {
	if start > len(path) {
		if t, ok := terminal(n, method); ok {
			return t.handler, t.order, t.paramNames, true
		}
		if t, ok := wildcard(n, method); ok {
			return t.handler, t.order, t.paramNames, true
		}
		return 0, 0, nil, false
	}
	s, e := nextSeg(path, start)
	seg := path[s:e]
	if idx, ok := n.statics[string(seg)]; ok {
		saved := *count
		if h, order, names, ok := matchFast(n.children[idx], method, path, nextStart(e, len(path)), params, count); ok {
			return h, order, names, true
		}
		*count = saved
	}
	if n.param >= 0 && e > s {
		added := false
		if *count < 16 {
			params[*count] = Param{start: uint32(s), len: uint32(e - s)}
			*count = *count + 1
			added = true
		}
		if h, order, names, ok := matchFast(n.children[n.param], method, path, nextStart(e, len(path)), params, count); ok {
			return h, order, names, true
		}
		if added {
			*count = *count - 1
		}
	}
	if t, ok := wildcard(n, method); ok {
		return t.handler, t.order, t.paramNames, true
	}
	return 0, 0, nil, false
}

func regexOK(kind RegexKind, b []byte) bool {
	if len(b) == 0 {
		return false
	}
	for _, c := range b {
		switch kind {
		case ReDigits:
			if c < '0' || c > '9' {
				return false
			}
		case ReLower:
			if c < 'a' || c > 'z' {
				return false
			}
		case ReAlnum:
			if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-') {
				return false
			}
		}
	}
	return true
}

func matchFallback(r *Route, method uint8, path []byte, params *[16]Param, count *int) bool {
	if !(r.method == method || r.method == 2) {
		return false
	}
	*count = 0
	start := slashStart(path)
	for _, seg := range r.segs {
		if seg.kind == SegWildcard {
			return true
		}
		if start > len(path) {
			return false
		}
		s, e := nextSeg(path, start)
		switch seg.kind {
		case SegStatic:
			if !bytesEqualString(path[s:e], seg.value) {
				return false
			}
		case SegParam:
			if e == s {
				return false
			}
			if *count < 16 {
				params[*count] = Param{start: uint32(s), len: uint32(e - s)}
				*count = *count + 1
			}
		case SegRegex:
			if !regexOK(seg.re, path[s:e]) {
				return false
			}
			if *count < 16 {
				params[*count] = Param{start: uint32(s), len: uint32(e - s)}
				*count = *count + 1
			}
		}
		start = nextStart(e, len(path))
	}
	return start > len(path)
}

func prefixMatches(prefix string, path []byte) bool {
	if prefix == "/" {
		return true
	}
	if len(path) == len(prefix) {
		return bytesEqualString(path, prefix)
	}
	if len(path) > len(prefix) && path[len(prefix)] == '/' {
		return bytesEqualString(path[:len(prefix)], prefix)
	}
	return false
}

//go:wasmexport buffer_ptr
func bufferPtr() uint32 {
	return uint32(uintptr(unsafe.Pointer(&buf[0])))
}

//go:wasmexport result_ptr
func resultPtr() uint32 {
	return uint32(uintptr(unsafe.Pointer(&result[0])))
}

//go:wasmexport add
func add(method uint32, pathLen uint32, handler uint32) int32 {
	m, ok := parseMethod(method)
	if !ok {
		return -1
	}
	pattern := string(buf[:pathLen])
	order := nextOrder
	nextOrder++
	if m == 2 && len(pattern) > 0 && pattern[len(pattern)-1] == '*' {
		base := pattern[:len(pattern)-1]
		for len(base) > 0 && base[len(base)-1] == '/' {
			base = base[:len(base)-1]
		}
		prefix := base
		if prefix == "" {
			prefix = "/"
		}
		middlewares = append(middlewares, Middleware{method: m, prefix: prefix, handler: handler, order: order})
		return 0
	}
	variants, ok := expandOptional(pattern)
	if !ok {
		return -3
	}
	for _, v := range variants {
		segs, ok := parseSegs(v)
		if !ok {
			return -3
		}
		routes = append(routes, Route{method: m, pattern: v, handler: handler, order: order, keyLen: computeKeyLen(v), segs: segs, names: paramNames(segs)})
	}
	return 0
}

//go:wasmexport finalize
func finalize() int32 {
	for i := 0; i < HSIZE; i++ {
		head[i] = -1
	}
	for i := range routes {
		h := hashBytes([]byte(routes[i].pattern[:routes[i].keyLen]))
		b := h & (HSIZE - 1)
		eh[i] = h
		enext[i] = head[b]
		head[b] = int32(i)
	}
	fastReady = true
	return 0
}

//go:wasmexport match_id
func matchID(method uint32, pathLen uint32) int32 {
	if matchPath(method, pathLen) == 0 {
		return -1
	}
	return int32(result[1])
}

func appendRouteOut(r *Route, m uint8, path []byte) {
	if gHc >= 8 {
		return
	}
	count := 0
	if matchFallback(r, m, path, &gPbuf[gHc], &count) {
		gOrders[gHc] = r.order
		gIds[gHc] = r.handler
		gNames[gHc] = r.names
		gPcs[gHc] = count
		gHc++
	}
}

//go:wasmexport match_path
func matchPath(method uint32, pathLen uint32) int32 {
	m, ok := parseMethod(method)
	if !ok {
		return 0
	}
	path := buf[:pathLen]
	gHc = 0
	for _, mw := range middlewares {
		if (mw.method == m || mw.method == 2) && prefixMatches(mw.prefix, path) && gHc < 8 {
			gOrders[gHc] = mw.order
			gIds[gHc] = mw.handler
			gNames[gHc] = nil
			gPcs[gHc] = 0
			gHc++
		}
	}
	if fastReady {
		var bounds [16]int
		bn := 0
		pos := slashStart(path)
		for pos <= len(path) {
			end := pos
			for end < len(path) && path[end] != '/' {
				end++
			}
			if end > pos && bn < 16 {
				bounds[bn] = end
				bn++
			}
			if end >= len(path) {
				break
			}
			pos = end + 1
		}
		for bi := bn - 1; bi >= 0; bi-- {
			plen := bounds[bi]
			h := hashBytes(path[:plen])
			e := head[h&(HSIZE-1)]
			for e >= 0 {
				r := &routes[int(e)]
				if r.keyLen == plen && bytesEqualString(path[:plen], r.pattern[:plen]) {
					appendRouteOut(r, m, path)
				}
				e = enext[int(e)]
			}
		}
		if len(path) > 0 && path[0] == '/' && (bn == 0 || bounds[0] != 1) {
			h := hashBytes(path[:1])
			e := head[h&(HSIZE-1)]
			for e >= 0 {
				r := &routes[int(e)]
				if r.keyLen == 1 && r.pattern[0] == '/' {
					appendRouteOut(r, m, path)
				}
				e = enext[int(e)]
			}
		}
	} else {
		for i := range routes {
			appendRouteOut(&routes[i], m, path)
		}
	}
	if gHc == 0 {
		return 0
	}
	for i := 1; i < gHc; i++ {
		o := gOrders[i]
		id := gIds[i]
		nm := gNames[i]
		pc := gPcs[i]
		pb := gPbuf[i]
		j := i - 1
		for j >= 0 && gOrders[j] > o {
			gOrders[j+1] = gOrders[j]
			gIds[j+1] = gIds[j]
			gNames[j+1] = gNames[j]
			gPcs[j+1] = gPcs[j]
			gPbuf[j+1] = gPbuf[j]
			j--
		}
		gOrders[j+1] = o
		gIds[j+1] = id
		gNames[j+1] = nm
		gPcs[j+1] = pc
		gPbuf[j+1] = pb
	}
	result[0] = uint32(gHc)
	off := 1
	for i := 0; i < gHc; i++ {
		result[off] = gIds[i]
		result[off+1] = uint32(gPcs[i])
		off += 2
		for j := 0; j < gPcs[i]; j++ {
			name := ""
			if j < len(gNames[i]) {
				name = gNames[i][j]
			}
			var ptr uint32
			if len(name) > 0 {
				ptr = uint32(uintptr(unsafe.Pointer(unsafe.StringData(name))))
			}
			result[off] = ptr
			result[off+1] = uint32(len(name))
			result[off+2] = gPbuf[i][j].start
			result[off+3] = gPbuf[i][j].len
			off += 4
		}
	}
	return 1
}

func main() {}
