/**
 * @module
 * `<Frame>` for `hono/jsx`. A frame is a part of a page that is rendered by another route.
 */

import type { Context } from '../../context'
import { raw } from '../../helper/html'
import type { Hono } from '../../hono'
import { getRequestContext } from '../../middleware/jsx-renderer'
import type { MiddlewareHandler } from '../../types'
import { jsx } from '../base'
import type { FC } from '../types'

const FRAME_HEADER = 'X-Hono-Frame'
const DEPTH_HEADER = 'X-Hono-Frame-Depth'
const MAX_DEPTH = 4

const apps: WeakMap<Context, Pick<Hono, 'fetch'>> = new WeakMap()

/**
 * Give `<Frame>` the app that renders the frames.
 *
 * @experimental
 * `frame` is an experimental feature.
 *
 * @example
 * ```tsx
 * const app = new Hono()
 * app.use(frame(app))
 * ```
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const frame = (app: Pick<Hono<any, any, any>, 'fetch'>): MiddlewareHandler =>
  function frame(c, next) {
    apps.set(c, app)
    return next()
  }

/**
 * Render the content of `src` in the page. `src` is rendered by a route of the same app, as a
 * request that has the `X-Hono-Frame` header, and `jsxRenderer()` drops its layout for it.
 * The request has the `cookie` and `authorization` headers of the page.
 *
 * It needs `frame()` and `jsxRenderer()`.
 *
 * @experimental
 * `Frame` is an experimental feature.
 */
export const Frame: FC<{ name: string; src: string | URL }> = async ({ name, src }) => {
  const c = getRequestContext()
  const app = apps.get(c)
  if (!app) {
    throw new Error('<Frame> needs the frame() middleware: app.use(frame(app))')
  }

  const page = new URL(c.req.url)
  const url = new URL(src, page)
  if (url.origin !== page.origin) {
    throw new Error(`<Frame> src must be the same origin as the page: ${url}`)
  }
  const depth = Number(c.req.header(DEPTH_HEADER) ?? 0)
  if (depth >= MAX_DEPTH) {
    throw new Error(`<Frame> is nested more than ${MAX_DEPTH} times: ${url}`)
  }

  const headers = new Headers({ [FRAME_HEADER]: name, [DEPTH_HEADER]: String(depth + 1) })
  for (const key of ['cookie', 'authorization']) {
    const value = c.req.header(key)
    if (value) {
      headers.set(key, value)
    }
  }
  let executionCtx
  try {
    executionCtx = c.executionCtx
  } catch {
    // no ExecutionContext in this runtime
  }
  const res = await app.fetch(new Request(url, { headers }), c.env, executionCtx)

  if (!res.ok && !(res.status >= 400 && res.status < 500)) {
    throw new Error(`<Frame> got ${res.status} from ${url}`)
  }
  if (!res.headers.get('content-type')?.toLowerCase().startsWith('text/html')) {
    throw new Error(`<Frame> got a response that is not HTML from ${url}`)
  }
  return jsx(
    'hono-frame',
    { name, src: String(src), style: 'display:contents', 'data-loaded': '' },
    raw(await res.text())
  )
}
