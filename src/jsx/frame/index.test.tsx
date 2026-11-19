import { Frame, frame } from '.'
/** @jsxImportSource ../ */
import type { Context } from '../../context'
import { Hono } from '../../hono'
import { jsxRenderer } from '../../middleware/jsx-renderer'

// other tests of this project augment ContextRenderer, which makes `title` required
const render = (c: Context, content: Parameters<Context['render']>[0]) =>
  c.render(content, { title: '' })

const createApp = () => {
  const app = new Hono()
  app.use(frame(app))
  app.use(
    '*',
    jsxRenderer(({ children }) => (
      <html>
        <body>{children}</body>
      </html>
    ))
  )
  app.onError((c) => c.text(c.error?.message ?? '', 500))
  return app
}

describe('Frame', () => {
  it('embeds the response of the route, which renders without the layout for a frame', async () => {
    const app = createApp()
    app.get('/cart', (c) =>
      render(
        c,
        <ul>
          <li>apple</li>
        </ul>
      )
    )
    app.get('/', (c) => render(c, <Frame name='cart' src='/cart' />))

    const page = await app.request('/')
    expect(await page.text()).toBe(
      '<!DOCTYPE html><html><body><hono-frame name="cart" src="/cart" style="display:contents" data-loaded=""><ul><li>apple</li></ul></hono-frame></body></html>'
    )

    const direct = await app.request('/cart')
    expect(await direct.text()).toBe(
      '<!DOCTYPE html><html><body><ul><li>apple</li></ul></body></html>'
    )

    const fragment = await app.request('/cart', { headers: { 'X-Hono-Frame': 'cart' } })
    expect(await fragment.text()).toBe('<ul><li>apple</li></ul>')
    // the same URL is a page or a frame, so a cache has to keep them apart
    for (const res of [page, direct, fragment]) {
      expect(res.headers.get('Vary')).toContain('X-Hono-Frame')
    }
  })

  it('sends the name of the frame, and accepts a URL as src', async () => {
    const app = createApp()
    app.get('/who', (c) => render(c, <p>{c.req.header('X-Hono-Frame')}</p>))
    app.get('/', (c) => render(c, <Frame name='cart' src={new URL('/who', 'http://localhost')} />))

    const res = await app.request('/')
    expect(await res.text()).toContain('<p>cart</p>')
  })

  it('forwards the cookie and authorization headers only', async () => {
    const app = createApp()
    app.get('/echo', (c) =>
      render(
        c,
        <p>
          {c.req.header('cookie')}|{c.req.header('authorization')}|{c.req.header('x-secret') ?? '-'}
        </p>
      )
    )
    app.get('/', (c) => render(c, <Frame name='echo' src='/echo' />))

    const res = await app.request('/', {
      headers: { Cookie: 'a=1', Authorization: 'Bearer t', 'X-Secret': 's' },
    })
    expect(await res.text()).toContain('<p>a=1|Bearer t|-</p>')
  })

  it('embeds a 4xx response that is HTML', async () => {
    const app = createApp()
    app.get('/missing', (c) => {
      c.status(404)
      return render(c, <p>none</p>)
    })
    app.get('/', (c) => render(c, <Frame name='missing' src='/missing' />))

    const res = await app.request('/')
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('<p>none</p>')
  })

  describe('errors', () => {
    const request = async (setup: (app: Hono) => void, src: string, withMiddleware = true) => {
      const app = withMiddleware ? createApp() : new Hono()
      if (!withMiddleware) {
        app.use(jsxRenderer(({ children }) => <>{children}</>))
        app.onError((c) => c.text(c.error?.message ?? '', 500))
      }
      setup(app)
      app.get('/', (c) => render(c, <Frame name='x' src={src} />))
      const res = await app.request('/')
      return [res.status, await res.text()] as const
    }

    it('needs frame()', async () => {
      const [status, text] = await request(() => {}, '/x', false)
      expect(status).toBe(500)
      expect(text).toContain('frame() middleware')
    })

    it('rejects another origin', async () => {
      const [status, text] = await request(() => {}, 'https://example.com/x')
      expect(status).toBe(500)
      expect(text).toContain('same origin')
    })

    it('rejects a response that is not HTML', async () => {
      const [status, text] = await request((app) => app.get('/x', (c) => c.json({})), '/x')
      expect(status).toBe(500)
      expect(text).toContain('not HTML')
    })

    it.each([
      ['a 5xx response', (c: Context) => c.html('<p>x</p>', 500), '500'],
      ['a redirect', (c: Context) => c.redirect('/y'), '302'],
    ])('rejects %s', async (_, handler, code) => {
      const [status, text] = await request((app) => app.get('/x', handler), '/x')
      expect(status).toBe(500)
      expect(text).toContain(code)
    })

    it('stops a frame that includes itself', async () => {
      let requests = 0
      const [status, text] = await request(
        (app) =>
          app.get('/x', (c) => {
            requests++
            return render(c, <Frame name='x' src='/x' />)
          }),
        '/x'
      )
      expect(status).toBe(500)
      // the innermost frame throws, and each level reports the 5xx of the one below
      expect(text).toContain('500')
      expect(requests).toBe(4)
    })
  })
})
