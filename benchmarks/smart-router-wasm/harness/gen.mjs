export function genRoutes(composition, count) {
  const routes = []
  let i = 0
  if (composition === 'middleware') {
    routes.push(['ALL', '/*', 0])
  }
  while (routes.length < count) {
    const id = routes.length
    let method = 'GET'
    let path
    if (composition === 'static') {
      path = `/s${i}/a/b`
    } else if (composition === 'dynamic') {
      path = `/d${i}/:id`
    } else if (composition === 'wildcard') {
      path = `/w${i}/*`
    } else if (composition === 'mixed' || composition === 'middleware') {
      const k = i % 3
      if (k === 0) path = `/s${i}/a/b`
      else if (k === 1) path = `/d${i}/:id`
      else path = `/w${i}/*`
    } else if (composition === 'regex') {
      path = `/r${i}/:id{[0-9]+}`
    } else if (composition === 'optional') {
      path = `/o${i}/:id?`
    } else if (composition === 'shared') {
      path = `/api/v1/g${i}/items/:id`
    } else if (composition === 'deep') {
      path = `/api/v1/g${i}/a/b/c/:id`
    } else if (composition === 'static-shared') {
      path = `/api/v1/g${i}/a/b`
    } else if (composition === 'conflict') {
      path = `/c${i}/comments`
    } else {
      throw new Error('unknown composition ' + composition)
    }
    routes.push([method, path, id])
    if (composition === 'conflict' && routes.length < count) {
      routes.push([method, `/c${i}/:id`, routes.length])
    }
    i++
  }
  return routes.slice(0, count)
}

function sampleRegex(re) {
  if (re.includes('0-9')) return '123'
  if (re.includes('a-z')) return 'abc'
  if (re.includes('A-Z')) return 'ABC'
  return 'abc123'
}

export function pathFor(pattern, variant = 0) {
  let p = pattern
  p = p.replace(/\/:([A-Za-z0-9_]+)\{([^}]+)\}/g, (_, _name, re) => '/' + sampleRegex(re))
  if (p.includes('?')) {
    if (variant === 0) {
      p = p.replace(/\/:([A-Za-z0-9_]+)\?/g, '')
    } else {
      p = p.replace(/\/:([A-Za-z0-9_]+)\?/g, '/abc123')
    }
  }
  p = p.replace(/\/:([A-Za-z0-9_]+)/g, '/abc123')
  p = p.replace(/\/\*$/, '/a/b/c')
  if (p === '/*') p = '/a/b/c'
  return p
}

export function genRequests(routes) {
  const set = new Set()
  for (const [, pattern] of routes) {
    if (pattern === '/*') {
      set.add('/a/b/c')
      continue
    }
    set.add(pathFor(pattern, 0))
    if (pattern.includes('?')) set.add(pathFor(pattern, 1))
  }
  // add misses
  const n = Math.max(1, Math.floor(set.size / 10))
  for (let i = 0; i < n; i++) set.add(`/not-found/${i}/x`)
  return [...set]
}

export function mulberry32(seed) {
  let a = seed >>> 0
  return function () {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function shuffle(arr, seed = 12345) {
  const rnd = mulberry32(seed)
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}
